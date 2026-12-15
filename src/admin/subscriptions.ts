/**
 * 管理后台：订阅与结算 `/api/admin/subscriptions*`、`/api/admin/customers*`
 *
 * 现在这里承担两件事：
 *   1. **本地开发/运营兜底**：手工开通订阅、看结算会写出什么（不需要先打通支付）；
 *   2. **结算入口**：`POST /subscriptions/settle` 与定时任务共用 `runSettlement()`，
 *      同一份代码、同一个幂等语义。
 *
 * 支付接入后，`POST /subscriptions` 会被「订单 fulfilled」调用，语义不变——
 * 它只是把**成交那一刻**的套餐快照写成订阅行。
 */

import { planForClient, rowToPlan } from "../plans/model";
import { statusOf, subscriptionFromPlan } from "../plans/subscription";
import {
  customerSubscription,
  listChanges,
  logChange,
  runSettlement,
  upsertSubscription,
} from "../subscriptions/store";
import { adjustSubscription } from "../subscriptions/adjust";
import { setCustomerHold } from "../subscriptions/hold";
import { setSubscriptionLines } from "../subscriptions/lines";
import { provisionSubscriptionNow } from "../platform/provision";
import { pollOrderOnce } from "../payments/poll";
import { refundOrder } from "../payments/refund";

import type { Env } from "../env";
import type { PlanRow } from "../plans/model";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

const fail = (status: number, error: string, message?: string): Response =>
  json(message ? { error, message } : { error }, status);

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

async function audit(env: Env, actor: string, action: string, target: string, detail?: unknown): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(new Date().toISOString(), actor, action, target, detail === undefined ? null : JSON.stringify(detail))
    .run();
}

/** 订阅快照里的 `line_ids` 是 JSON 文本；空/坏值按"全部线路"（`[]`）—— 与 `store.ts` 同口径 */
function parseLineIds(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value)
      ? value.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];
  } catch {
    return [];
  }
}

export async function handleAdminSubscriptions(
  request: Request,
  env: Env,
  actor: string,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/admin/, "");
  const method = request.method;

  // ── 客户列表：带上"当前订阅 + 算出来的状态" ──
  //    单行模型下这就是全部真相：一个客户一行订阅（domain.md §1.2）
  if (method === "GET" && path === "/customers") {
    // 审核码管理页的两个查询：
    //   review=1 只看已启用审核码的客户（低频道，不受客户列表 200 条窗口限制）
    //   q 按邮箱查任意客户，用来给新审核账号启用；最多 50 条
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const reviewOnly = url.searchParams.get("review") === "1";
    const where: string[] = [];
    const binds: string[] = [];
    if (reviewOnly) where.push("c.review_code IS NOT NULL");
    if (q) {
      where.push("instr(lower(c.email), ?) > 0");
      binds.push(q);
    }
    const limitSql = q ? "LIMIT 50" : reviewOnly ? "" : "LIMIT 200";
    const rows = await env.DB.prepare(
      `SELECT c.id, c.email, c.display_name, c.status, c.created_at, c.review_code,
              s.plan_id, s.kind AS sub_kind, s.expires_at, s.hold, s.hold_reason,
              s.period_anchor_day, s.traffic_remaining_gb, s.period_quota_gb,
              s.traffic_total_gb, s.period_extra_gb, s.licence_limit, s.paid_minor, s.trial,
              s.line_ids
         FROM customers c
         LEFT JOIN platform_subscriptions s ON s.customer_id = c.id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY c.id DESC ${limitSql}`,
    )
      .bind(...binds)
      .all<{
        id: number;
        email: string;
        display_name: string | null;
        status: string;
        created_at: string;
        review_code: string | null;
        plan_id: string | null;
        sub_kind: string | null;
        expires_at: string | null;
        hold: string | null;
        hold_reason: string | null;
        period_anchor_day: number | null;
        traffic_remaining_gb: number | null;
        period_quota_gb: number | null;
        traffic_total_gb: number | null;
        period_extra_gb: number | null;
        licence_limit: number | null;
        paid_minor: number | null;
        trial: number | null;
        line_ids: string | null;
      }>();

    const customers = (rows.results ?? []).map((r) => {
        if (r.plan_id === null) {
          return {
            id: r.id,
            email: r.email,
            display_name: r.display_name,
            created_at: r.created_at,
            review_code: r.review_code,
            subscription: null,
          };
        }
        const state = statusOf(
          {
            hold: (r.hold ?? "none") as "none" | "frozen" | "revoked",
            hold_reason: r.hold_reason,
            expires_at: r.expires_at,
            traffic_remaining_gb: r.traffic_remaining_gb,
            kind: (r.sub_kind ?? "period") as "period" | "traffic" | "addon",
            period_anchor_day: r.period_anchor_day,
            trial: r.trial === 1,
          },
          new Date(),
        );
        return {
          id: r.id,
          email: r.email,
          display_name: r.display_name,
          created_at: r.created_at,
          review_code: r.review_code,
          subscription: {
            plan_id: r.plan_id,
            kind: r.sub_kind,
            expires_at: r.expires_at,
            licence_limit: r.licence_limit,
            period_quota_gb: r.period_quota_gb,
            traffic_total_gb: r.traffic_total_gb,
            traffic_remaining_gb: r.traffic_remaining_gb,
            period_extra_gb: r.period_extra_gb,
            paid_minor: r.paid_minor,
            trial: r.trial === 1,
            // 线路权益快照（空 = 全部线路）：后台表格直接展示，避免再点一次详情
            line_ids: parseLineIds(r.line_ids),
            status: state.status,
            // 后台看到的是机器原因 + 用户文案两个字段
            status_reason: state.reason,
            status_text: state.status_text,
          },
        };
    });
    return json({ customers });
  }

  // ── 订单列表（最近 200 条；可按状态 / 客户过滤）──
  if (method === "GET" && path === "/orders") {
    const status = url.searchParams.get("status");
    const customerId = Number(url.searchParams.get("customer_id") ?? 0);
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 100) || 100, 200);
    const where: string[] = [];
    const binds: (string | number)[] = [];
    if (status) {
        where.push("o.status = ?");
        binds.push(status);
    }
    if (customerId) {
        where.push("o.customer_id = ?");
        binds.push(customerId);
    }
    const rows = await env.DB.prepare(
        `SELECT o.id, o.code, o.customer_id, c.email, o.plan_id, o.kind, o.amount_minor,
                o.currency, o.source, o.payment_method, o.status, o.paid_at, o.created_at,
                o.provider_trade_no, o.pay_url, o.refunded_minor
           FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
           ${where.length ? "WHERE " + where.join(" AND ") : ""}
           ORDER BY o.id DESC LIMIT ?`,
    )
        .bind(...binds, limit)
        .all();
    return json({ orders: rows.results ?? [] });
  }

  // ── 人工退款（钱在网关侧操作，这里只记账 + 调整权益）──
  const refundOne = path.match(/^\/orders\/([A-Za-z0-9_-]{4,64})\/refund$/);
  if (method === "POST" && refundOne) {
    const body = await readBody(request);
    const result = await refundOrder(env, {
        orderCode: refundOne[1]!,
        amountMinor: Number(body.amount_minor),
        reason: String(body.reason ?? ""),
        gatewayRef:
          typeof body.gateway_ref === "string" ? body.gateway_ref : undefined,
        actor,
    });
    if (!result.ok) return fail(result.status, result.code, result.message);
    await audit(env, actor, "order_refunded", refundOne[1]!, {
        amount_minor: result.refundedMinor,
        total_refunded_minor: result.totalRefundedMinor,
        voided: result.voided,
        platform_synced: result.platformSynced,
    });
    return json(result);
  }

  // ── 手动查单（客服兜底）──
  //  过期订单不再自动查（`payments/poll.ts` 的边界之一），客服就靠这个按钮问网关一次。
  //  与自动查单走同一段 `queryOnce()`，判据完全一致；只是不看 TTL、也不改自动节奏。
  const pollOne = path.match(/^\/orders\/([A-Za-z0-9_-]{4,64})\/poll$/);
  if (method === "POST" && pollOne) {
    const result = await pollOrderOnce(env, pollOne[1]!);
    if (!result) return fail(404, "order_not_found");
    await audit(env, actor, "order_polled", pollOne[1]!, { verdict: result.verdict });
    return json(result);
  }

  if (method === "POST" && path === "/customers") {
    const body = await readBody(request);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, "invalid_email");
    const exists = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`).bind(email)
        .first<{ id: number }>();
    if (exists) return json({ customer: { id: exists.id, email } });
    const res = await env.DB.prepare(
        `INSERT INTO customers (uuid, email, display_name, status, created_at)
         VALUES (?, ?, ?, 'active', ?)`,
    )
        .bind(
          crypto.randomUUID(),
          email,
          typeof body.display_name === "string" ? body.display_name : null,
          new Date().toISOString(),
        )
        .run();
    const id = Number(res.meta.last_row_id ?? 0);
    await audit(env, actor, "customer_created", String(id), { email });
    return json({ customer: { id, email } }, 201);
  }

  // ── 审核登录码：给 App Store 审核员一个不依赖邮箱的入口 ──
  //    管理员填 6 位数字即启用，传空即停止；明文存是为了后台能随时复制进审核备注。
  const reviewCodeOne = /^\/customers\/(\d+)\/review-code$/.exec(path);
  if (method === "POST" && reviewCodeOne) {
    const customerId = Number(reviewCodeOne[1]);
    const customer = await env.DB.prepare(`SELECT id, email FROM customers WHERE id = ?`)
        .bind(customerId)
        .first<{ id: number; email: string }>();
    if (!customer) return fail(404, "customer_not_found");

    const body = await readBody(request);
    const raw = body.review_code;
    const code = raw === null || raw === undefined ? "" : String(raw).trim();
    if (code !== "" && !/^\d{6}$/.test(code)) {
        return fail(400, "invalid_review_code", "审核码必须是 6 位数字；留空表示停止");
    }

    await env.DB.prepare(`UPDATE customers SET review_code = ? WHERE id = ?`)
        .bind(code === "" ? null : code, customerId)
        .run();
    await audit(env, actor, code === "" ? "review_code_cleared" : "review_code_set", String(customerId), {
        email: customer.email,
    });
    return json({ ok: true, review_code: code === "" ? null : code });
  }

  // ── 当前订阅 + 变更流水（单行模型：一个客户一条） ──
  if (method === "GET" && path === "/subscriptions") {
    const customerId = Number(url.searchParams.get("customer_id") ?? 0);
    if (!customerId) return fail(400, "customer_id_required");
    const subscription = await customerSubscription(env, customerId);
    return json({
        subscription,
        // 状态是算出来的，顺带把原因给后台，避免运营自己算
        state: subscription ? statusOf(subscription) : null,
        changes: await listChanges(env, customerId),
    });
  }

  // ── 手工开通（本地开发 / 运营补单）──
  if (method === "POST" && path === "/subscriptions") {
    const body = await readBody(request);
    const customerId = Number(body.customer_id ?? 0);
    const planId = typeof body.plan_id === "string" ? body.plan_id.trim() : "";
    if (!customerId) return fail(400, "customer_id_required");
    if (!planId) return fail(400, "plan_id_required");

    const planRow = await env.DB.prepare(
        `SELECT id, name, kind, price_minor, currency, licence_limit, term_days, monthly_quota_gb,
           traffic_gb, validity_days, line_ids, up_mbps, down_mbps, sales_channels,
           store_product_id, sort_order, status, retired_at
         FROM plans WHERE id = ?`,
    ).bind(planId).first<PlanRow>();
    if (!planRow) return fail(404, "plan_not_found");

    const plan = rowToPlan(planRow);
    if (plan.kind === "addon") return fail(400, "addon_not_main_subscription", "加购包请走换购流程（暂未开放）");

    const paidMinor = body.paid_minor === undefined || body.paid_minor === null
        ? plan.price_minor
        : Number(body.paid_minor);
    if (!Number.isFinite(paidMinor) || paidMinor < 0) return fail(400, "invalid_paid_minor");

    const now = body.now ? new Date(String(body.now)) : undefined;
    // 单行模型：手工开通 = 覆盖这一行（历史进流水）
    const before = await customerSubscription(env, customerId);
    const draft = subscriptionFromPlan(plan, { customerId, paidMinor, now });
    const id = await upsertSubscription(env, { ...draft, id: before?.id ?? 0 });
    const after = await customerSubscription(env, customerId);
    await logChange(env, {
        customer_id: customerId,
        subscription_id: id,
        action: "new",
        before,
        after,
        paid_minor: paidMinor,
        detail: { plan_id: plan.id, kind: plan.kind, by: "admin" },
    });
    await audit(env, actor, "subscription_created", String(id), { plan: plan.id, paid_minor: paidMinor });
    return json({ subscription: { id, ...draft }, plan: planForClient(plan) }, 201);
  }

  // ── 重新落账这一条订阅（平台客户被误删 / id 丢失 / 手工开通没落账）──
  //    按当前订阅**全量**写（`new`）：这是运维事故的补救，宁可多给（本周期满额）
  //    也不能修完还是不能用。cf-api 没有 undelete ⇒ 真被删过就必然换码。
  const provisionOne = /^\/customers\/(\d+)\/provision$/.exec(path ?? "");
  if (method === "POST" && provisionOne) {
    const customerId = Number(provisionOne[1]);
    const sub = await customerSubscription(env, customerId);
    if (!sub) return fail(404, "no_subscription", "这个客户还没有订阅");
    try {
        const provisioned = await provisionSubscriptionNow(env, sub, "new");
        await audit(env, actor, "subscription_provisioned", String(customerId), {
          old_platform_customer_id: sub.platform_customer_id,
          platform_customer_id: provisioned.platformCustomerId,
        });
        return json({
          ok: true,
          platform_customer_id: provisioned.platformCustomerId,
          activation_code: provisioned.code,
          // `true` = 原来绑过平台客户、现在换成了新的（码换了 ⇒ 用户的设备要重新取许可）
          replaced:
            Boolean(sub.platform_customer_id) &&
            sub.platform_customer_id !== provisioned.platformCustomerId,
        });
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return fail(502, "platform_failed", `落账失败：${message}`);
    }
  }

  // ── **直接调整权益**（特殊补偿通道）──
  //    与礼包的边界：礼包是营销活动（有人群/名额/统计、用户自己来领）；
  //    这里是"给某一个人补一点"，不绑定活动、不进营销统计，但**必须写原因**。
  // ── 临时冻结 / 解冻（停服务，不减权益；契约 §2.6 ⑦）──
  const holdOne = /^\/customers\/(\d+)\/hold$/.exec(path ?? "");
  if (method === "POST" && holdOne) {
    const body = await readBody(request);
    const result = await setCustomerHold(env, {
        customerId: Number(holdOne[1]),
        frozen: body.frozen !== false,
        reason: typeof body.reason === "string" ? body.reason : "",
    });
    if (!result.ok) {
        return fail(result.code === "no_subscription" ? 404 : 400, result.code, result.message);
    }
    await audit(env, actor, result.hold === "frozen" ? "customer_frozen" : "customer_unfrozen",
        String(holdOne[1]), { reason: body.reason });
    return json({ ok: true, hold: result.hold, platform_synced: result.platform_synced });
  }

  // ── 线路权益：单独给一个客户开/关线路（不重开订阅）──
  //    写的是订阅快照（`platform_subscriptions.line_ids`），所以续费/落账不会丢；
  //    换套餐会被新套餐的线路覆盖（`domain.md` I3：CRM 账本为准）。
  const linesOne = /^\/customers\/(\d+)\/lines$/.exec(path);
  if (method === "POST" && linesOne) {
    const body = await readBody(request);
    if (!Array.isArray(body.line_ids) && body.line_ids !== null) {
        return fail(400, "invalid_line_ids", "line_ids 必须是数组（空数组 = 全部线路）");
    }
    const result = await setSubscriptionLines(env, {
        customerId: Number(linesOne[1]),
        lineIds: body.line_ids ?? [],
        reason: typeof body.reason === "string" ? body.reason : "",
        operator: actor,
    });
    if (!result.ok) {
        const status =
          result.error === "no_subscription" ? 404 : result.error === "platform_failed" ? 502 : 400;
        return fail(status, result.error ?? "invalid", result.message);
    }
    await audit(env, actor, "subscription_lines_changed", String(linesOne[1]), {
        before: result.before?.line_ids ?? [],
        after: result.applied,
        reason: typeof body.reason === "string" ? body.reason.trim() : "",
    });
    return json({
        ok: true,
        subscription: result.after,
        applied: result.applied,
        platform_synced: result.platform_synced,
    });
  }

  if (method === "POST" && path === "/subscriptions/adjust") {
    const body = await readBody(request);
    const customerId = Number(body.customer_id ?? 0);
    if (!customerId) return fail(400, "customer_id_required");

    const result = await adjustSubscription(env, {
        customerId,
        days: body.days === undefined || body.days === null ? 0 : Number(body.days),
        gb: body.gb === undefined || body.gb === null ? 0 : Number(body.gb),
        reason: typeof body.reason === "string" ? body.reason : "",
        operator: actor,
    });

    if (!result.ok) {
        const status =
          result.error === "no_subscription" ? 404 : result.error === "platform_unreadable" ? 502 : 400;
        return fail(status, result.error ?? "invalid", result.message);
    }

    await audit(env, actor, "subscription_adjusted", String(customerId), {
        days: result.applied.days,
        gb: result.applied.gb,
        reason: (body.reason as string).trim(),
    });

    return json({
        subscription: result.after,
        applied: result.applied,
        records: result.records,
        platform_synced: result.platform_synced,
    });
  }

  // ── 跑一次结算（默认 dry-run，避免误写线上）──
  if (method === "POST" && path === "/subscriptions/settle") {
    const body = await readBody(request);
    const dryRun = body.dry_run !== false;
    const customerId = body.customer_id ? Number(body.customer_id) : undefined;
    const report = await runSettlement(env, { dryRun, customerId });
    if (!dryRun && report.settled) {
        await audit(env, actor, "subscriptions_settled", "-", { settled: report.settled });
    }
    return json({ ...report, dry_run: dryRun });
  }

  return null;
}
