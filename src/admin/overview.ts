/**
 * 管理后台：概览 `/api/admin/overview`
 *
 * 为什么放在服务端聚合、而不是前端拿 `/customers` + `/orders` 自己算：
 * 那两个列表端点都有条数上限（200），概览要的是**全量计数**与**今日窗口**，
 * 数据一多就会算错，而且会白拉几万行。
 *
 * 口径（与 `docs/domain.md` 对齐，详见 `docs/admin.md` §5.1）：
 *   - 收入 = 窗口内已支付金额（按 `paid_at`）− 窗口内退款（按 `refunds.at`）；
 *     排除 `source in (mock, test, sandbox)`；**不含渠道手续费**（CRM 没有费率数据）。
 *   - 「今日」由前端按**浏览器本地时区**算出的 `since/until` 决定；不传则退回 UTC 当天。
 *   - 有效订阅 / 即将到期复用 `statusOf()` —— 与「客户」页展示的状态必须是同一个口径。
 */
import { statusOf } from "../plans/subscription";
import { NON_REVENUE_SOURCES } from "./revenue";
import { parseWindow } from "./window";
import { needsOnboarding } from "./onboarding";

import type { Env } from "../env";

const DAY_MS = 86_400_000;
/** 即将到期=未来多少天内（与页面文案一致） */
const EXPIRING_DAYS = 7;
/** 最近订单/即将到期各展示几条 */
const PREVIEW_LIMIT = 8;
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

const fail = (status: number, error: string, message?: string): Response =>
  json(message ? { error, message } : { error }, status);

export async function handleAdminOverview(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/admin/, "");
  if (request.method !== "GET" || path !== "/overview") return null;

  const now = new Date();
  const nowIso = now.toISOString();
  const window = parseWindow(
    url,
    now,
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())),
  );
  if (!window) {
    return fail(400, "invalid_window", "since / until 必须是 ISO 时间，且 until 不早于 since");
  }

  const [customerRow, subRow, orderRow, paidRow, refundRow, recentOrders, expiringRows] =
    await Promise.all([
      env.DB.prepare(
        `SELECT
           (SELECT COUNT(*) FROM customers) AS total,
           (SELECT COUNT(*) FROM customers WHERE created_at >= ? AND created_at < ?) AS created
         `,
      )
        .bind(window.since, window.until)
        .first<{ total: number; created: number }>(),

      // 与 statusOf() 同序：先冻结，再到期，再流量耗尽；active = 总数 − 前三类。
      // 顺序与 `src/plans/subscription.ts` 的 statusOf 保持一致，改口径要两边一起改。
      env.DB.prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN hold IN ('frozen','revoked') THEN 1 ELSE 0 END), 0) AS frozen,
           COALESCE(SUM(CASE WHEN hold NOT IN ('frozen','revoked')
                              AND expires_at IS NOT NULL AND expires_at <= ?
                             THEN 1 ELSE 0 END), 0) AS expired,
           COALESCE(SUM(CASE WHEN hold NOT IN ('frozen','revoked')
                              AND (expires_at IS NULL OR expires_at > ?)
                              AND traffic_remaining_gb IS NOT NULL AND traffic_remaining_gb <= 0
                             THEN 1 ELSE 0 END), 0) AS exhausted
         FROM platform_subscriptions`,
      )
        .bind(nowIso, nowIso)
        .first<{ total: number; frozen: number; expired: number; exhausted: number }>(),

      env.DB.prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
           COALESCE(SUM(CASE WHEN status = 'provisioning' THEN 1 ELSE 0 END), 0) AS provisioning
         FROM orders`,
      ).first<{ pending: number; provisioning: number }>(),

      env.DB.prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(amount_minor), 0) AS gross
           FROM orders
          WHERE paid_at IS NOT NULL AND paid_at >= ? AND paid_at < ?
            AND source NOT IN (${NON_REVENUE_SOURCES.map(() => "?").join(", ")})`,
      )
        .bind(window.since, window.until, ...NON_REVENUE_SOURCES)
        .first<{ count: number; gross: number }>(),

      env.DB.prepare(
        `SELECT COALESCE(SUM(r.amount_minor), 0) AS refunded
           FROM refunds r JOIN orders o ON o.id = r.order_id
          WHERE r.at >= ? AND r.at < ? AND r.status = 'done'
            AND o.source NOT IN (${NON_REVENUE_SOURCES.map(() => "?").join(", ")})`,
      )
        .bind(window.since, window.until, ...NON_REVENUE_SOURCES)
        .first<{ refunded: number }>(),

      env.DB.prepare(
        `SELECT o.id, o.code, o.customer_id, c.email, o.plan_id, o.kind, o.amount_minor,
                o.currency, o.source, o.payment_method, o.status, o.paid_at, o.created_at,
                o.provider_trade_no, o.pay_url, o.refunded_minor
           FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
          ORDER BY o.id DESC LIMIT ?`,
      )
        .bind(PREVIEW_LIMIT)
        .all(),

      // 候选行只取 7 天内到期的（量小），再用 statusOf 过滤出真正生效中的 —— 冻结/耗尽的
      // 订阅也会「到期」，但它们不是该提醒续费的那批。
      env.DB.prepare(
        `SELECT c.id AS customer_id, c.email, c.display_name,
                s.plan_id, p.name AS plan_name, s.expires_at,
                s.hold, s.hold_reason, s.kind, s.period_anchor_day,
                s.traffic_remaining_gb, s.trial
           FROM platform_subscriptions s
           JOIN customers c ON c.id = s.customer_id
           LEFT JOIN plans p ON p.id = s.plan_id
          WHERE s.expires_at IS NOT NULL AND s.expires_at > ? AND s.expires_at <= ?
          ORDER BY s.expires_at ASC`,
      )
        .bind(nowIso, new Date(now.getTime() + EXPIRING_DAYS * DAY_MS).toISOString())
        .all<{
          customer_id: number;
          email: string;
          display_name: string | null;
          plan_id: string;
          plan_name: string | null;
          expires_at: string;
          hold: string;
          hold_reason: string | null;
          kind: string;
          period_anchor_day: number | null;
          traffic_remaining_gb: number | null;
          trial: number;
        }>(),
    ]);

  const activeExpiring = (expiringRows.results ?? []).filter(
    (row) =>
      statusOf(
        {
          hold: (row.hold as "none" | "frozen" | "revoked") ?? "none",
          hold_reason: row.hold_reason,
          expires_at: row.expires_at,
          traffic_remaining_gb: row.traffic_remaining_gb,
          kind: row.kind as "period" | "traffic" | "addon",
          period_anchor_day: row.period_anchor_day,
          trial: row.trial === 1,
        },
        now,
      ).status === "active",
  );

  const subTotal = Number(subRow?.total ?? 0);
  const subInactive =
    Number(subRow?.frozen ?? 0) + Number(subRow?.expired ?? 0) + Number(subRow?.exhausted ?? 0);

  return json({
    window,
    // 前端据此决定要不要自动铺一次示例（零点击；失败不影响概览渲染）
    onboarding: { needed: await needsOnboarding(env) },
    customers: {
      total: Number(customerRow?.total ?? 0),
      created_in_window: Number(customerRow?.created ?? 0),
    },
    subscriptions: {
      total: subTotal,
      active: Math.max(0, subTotal - subInactive),
      expiring_7d: activeExpiring.length,
    },
    orders: {
      pending: Number(orderRow?.pending ?? 0),
      provisioning: Number(orderRow?.provisioning ?? 0),
      paid_in_window: Number(paidRow?.count ?? 0),
      revenue_minor: Number(paidRow?.gross ?? 0),
      refunds_minor: Number(refundRow?.refunded ?? 0),
    },
    recent_orders: recentOrders.results ?? [],
    expiring: activeExpiring.slice(0, PREVIEW_LIMIT).map((row) => ({
      customer_id: row.customer_id,
      email: row.email,
      display_name: row.display_name,
      plan_id: row.plan_id,
      plan_name: row.plan_name,
      expires_at: row.expires_at,
    })),
  });
}
