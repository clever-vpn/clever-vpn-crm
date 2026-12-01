/**
 * 管理后台：营销报表 `/api/admin/marketing/report`
 *
 * 只读聚合。数据源是 `redemptions`（核销事实）+ `orders`（钱）+ `promotions`（名称）。
 *
 * 口径（与页面、docs/promotion.md「营销报表」一致）：
 *   - 窗口按 `redemptions.settled_at`；礼包领取也有核销行（order_id NULL）。
 *   - 核销：窗口内已结算的核销行；退款**不撤销核销**（当前代码不删改 redemptions）。
 *   - 实收：订单 `amount_minor - refunded_minor`（全额退款为 0，部分退款按净额）。
 *   - 让利：`redemptions.discount_minor`（实际减免；比例券也能算）。
 *   - 新客/续费：按订单支付时，此前有没有已支付订单判定；与 `first_purchase` 同口径
 *     （金额 > 0、状态含 refunded、排除测试来源）。
 *   - 邀请：只统计被邀请人的首单优惠券；推荐人的推荐礼包不折金额。
 *   - 礼包：只有核销，没有订单/实收/让利。
 *
 * 为什么在服务端聚合：活动数不多，但核销/订单可能上万行；前端列表端点有条数上限。
 */
import { NON_REVENUE_SOURCES } from "./revenue";
import { parseWindow } from "./window";

import type { Env } from "../env";

const DAY_MS = 86_400_000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

const fail = (status: number, error: string, message?: string): Response =>
  json(message ? { error, message } : { error }, status);

interface AggRow {
  id: number;
  kind: string;
  status: string;
  name: string;
  redemptions: number;
  orders: number;
  revenue_minor: number;
  discount_minor: number;
  new_orders: number;
  renew_orders: number;
}

export async function handleAdminMarketingReport(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/admin/, "");
  if (request.method !== "GET" || path !== "/marketing/report") return null;

  const now = new Date();
  const window = parseWindow(url, now, new Date(now.getTime() - 30 * DAY_MS));
  if (!window) {
    return fail(400, "invalid_window", "since / until 必须是 ISO 时间，且 until 不早于 since");
  }

  // 来源是写死的常量，直接拼进 SQL；不把用户输入拼进查询。
  const excluded = NON_REVENUE_SOURCES.map((s) => `'${s}'`).join(", ");
  const priorPaid = `
    SELECT 1 FROM orders prev
     WHERE prev.customer_id = o.customer_id
       AND prev.id <> o.id
       AND prev.paid_at IS NOT NULL
       AND (prev.paid_at < o.paid_at
            OR (prev.paid_at = o.paid_at AND prev.id < o.id))
       AND prev.amount_minor > 0
       AND prev.status IN ('paid', 'provisioning', 'active', 'refunded')
       AND prev.source NOT IN (${excluded})`;

  const rows = await env.DB.prepare(
    `SELECT
       p.id AS id,
       p.kind AS kind,
       p.status AS status,
       p.name AS name,
       COALESCE(SUM(
         CASE WHEN r.id IS NOT NULL
                   AND (p.kind = 'gift'
                        OR (o.id IS NOT NULL AND o.source NOT IN (${excluded})))
              THEN 1 ELSE 0 END
       ), 0) AS redemptions,
       COUNT(DISTINCT CASE
         WHEN o.id IS NOT NULL AND o.source NOT IN (${excluded}) THEN o.id END
       ) AS orders,
       COALESCE(SUM(
         CASE WHEN o.id IS NOT NULL AND o.source NOT IN (${excluded})
              THEN MAX(0, o.amount_minor - o.refunded_minor) ELSE 0 END
       ), 0) AS revenue_minor,
       COALESCE(SUM(
         CASE WHEN o.id IS NOT NULL AND o.source NOT IN (${excluded})
              THEN r.discount_minor ELSE 0 END
       ), 0) AS discount_minor,
       COALESCE(SUM(
         CASE WHEN o.id IS NOT NULL AND o.paid_at IS NOT NULL
                   AND o.source NOT IN (${excluded})
                   AND NOT EXISTS (${priorPaid})
              THEN 1 ELSE 0 END
       ), 0) AS new_orders,
       COALESCE(SUM(
         CASE WHEN o.id IS NOT NULL AND o.paid_at IS NOT NULL
                   AND o.source NOT IN (${excluded})
                   AND EXISTS (${priorPaid})
              THEN 1 ELSE 0 END
       ), 0) AS renew_orders
     FROM promotions p
     LEFT JOIN redemptions r
       ON r.promotion_id = p.id
      AND r.settled_at IS NOT NULL
      AND r.settled_at >= ?
      AND r.settled_at < ?
     LEFT JOIN orders o ON o.id = r.order_id
     WHERE p.status IN ('active', 'ended')
     GROUP BY p.id
     ORDER BY revenue_minor DESC, redemptions DESC, p.id DESC`,
  )
    .bind(window.since, window.until)
    .all<AggRow>();

  const promotions = (rows.results ?? []).map((row) => {
    const orders = Number(row.orders ?? 0);
    const newOrders = Number(row.new_orders ?? 0);
    const renewOrders = Number(row.renew_orders ?? 0);
    return {
      id: Number(row.id),
      name: row.name,
      kind: row.kind,
      status: row.status,
      redemptions: Number(row.redemptions ?? 0),
      orders,
      revenue_minor: Number(row.revenue_minor ?? 0),
      discount_minor: Number(row.discount_minor ?? 0),
      new_orders: newOrders,
      renew_orders: renewOrders,
      // 礼包没有订单：占比没有分母，返回 null，页面显示 "—"
      new_share: orders > 0 ? newOrders / orders : null,
      renew_share: orders > 0 ? renewOrders / orders : null,
    };
  });

  const totals = promotions.reduce(
    (acc, row) => {
      acc.redemptions += row.redemptions;
      acc.orders += row.orders;
      acc.revenue_minor += row.revenue_minor;
      acc.discount_minor += row.discount_minor;
      acc.new_orders += row.new_orders;
      acc.renew_orders += row.renew_orders;
      return acc;
    },
    {
      redemptions: 0,
      orders: 0,
      revenue_minor: 0,
      discount_minor: 0,
      new_orders: 0,
      renew_orders: 0,
    },
  );

  return json({
    window,
    totals: {
      ...totals,
      discount_ratio: totals.revenue_minor > 0 ? totals.discount_minor / totals.revenue_minor : null,
    },
    promotions,
  });
}
