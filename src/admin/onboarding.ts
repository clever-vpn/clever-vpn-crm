/**
 * 开通预置 `/api/admin/onboarding/seed`
 *
 * 全新租户第一次进后台时，把「示例草稿 + 自测网关」铺好，让人不是面对三个空页面。
 *
 * 三条纪律（评审时别改回去）：
 *
 *  1. **示例数据只写 draft**：套餐 / 新客券 / 邀请奖励全是草稿 —— `draft` 不参与定价、不能下单、
 *     不触发任何营销计算。唯一直接启用（`live`）的是 mock 网关，它不产生真实扣款，而且
 *     `visibleGateways()` 强制要求白名单非空，白名单只有管理员自己。
 *  2. **只在全新租户上跑一次**：三张表全空 + 恰好一个管理员 + 没有 marker。跑完写
 *     `settings.onboarding_seeded`，所以租户把示例删掉后不会再被复活。
 *  3. **不造客户 / 订单 / 订阅**：管理员不是付费客户（客户是 `auth_id` + 邮箱的付费身份），
 *     造一个会让「客户 1 / 订单 0 / 收入 0」进统计口径。要验证支付，mock 网关够了。
 *
 * 幂等：重复调用只返回 `already_seeded`，不写第二份。
 */
import { insertPlan } from "./plans";
import { insertPromotion, validate as validatePromotion } from "./promotions";
import { insertSimpleGateway, normalize as normalizeGateway } from "./gateways";
import { validatePlan } from "../plans/model";

import type { Env } from "../env";

const MARK = "onboarding_seeded";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

async function countOf(env: Env, sql: string): Promise<number> {
  const row = await env.DB.prepare(sql).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** 只有「全新租户」才需要预置：三个业务表全空 + 恰好一个管理员 + 没跑过 */
export async function needsOnboarding(env: Env): Promise<boolean> {
  const marked = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(MARK)
    .first<{ value: string }>();
  if (marked) return false;

  const [plans, promos, gateways, admins] = await Promise.all([
    countOf(env, "SELECT COUNT(*) AS n FROM plans"),
    countOf(env, "SELECT COUNT(*) AS n FROM promotions"),
    countOf(env, "SELECT COUNT(*) AS n FROM payment_gateways WHERE status <> 'deleted'"),
    countOf(env, "SELECT COUNT(*) AS n FROM admin_users"),
  ]);
  return plans === 0 && promos === 0 && gateways === 0 && admins === 1;
}

/**
 * 预置内容。故意做成**一眼就是示例**：名字带「示例」、奖励值只是占位。
 * 默认套餐给出常见参数（30 元 / 30 天 / 100GB），租户可按需再改。
 */
async function seedAll(env: Env, adminEmail: string): Promise<Record<string, unknown>> {
  const created: Record<string, unknown> = {};

  // ── 1. 示例套餐（草稿：不上架、不能买）──
  const planResult = validatePlan({
    id: "sample-monthly",
    name: "示例套餐 · 月付 30 天 100GB",
    kind: "period",
    price_minor: 3000,
    currency: "CNY",
    licence_limit: 3,
    term_days: 30,
    monthly_quota_gb: 100,
    line_ids: [],
    sales_channels: [{ channel: "web_checkout", methods: ["alipay", "wechat"] }],
    status: "draft",
    visibility: "public",
    sort_order: 0,
  });
  if (!planResult.ok) return { error: "seed_plan_invalid", detail: planResult.errors };
  await insertPlan(env, planResult.plan);
  created.plan = planResult.plan.id;

  // ── 2. 新客券（草稿：不发码、不上墙、不生效）──
  const coupon = validatePromotion({
    name: "示例 · 新客立减 10%（未启用）",
    kind: "coupon",
    auto_apply: true,
    badge_label: "新客立减 10%",
    benefit_type: "percent",
    benefit_value: 10,
    audience: "new",
    new_user_within_days: 7,
  });
  if (!coupon.ok) return { error: "seed_coupon_invalid", detail: coupon.errors };
  created.coupon = await insertPromotion(env, coupon.value, "draft");

  // ── 3. 邀请奖励（草稿：奖励值是占位，等租户自己定）──
  const referral = validatePromotion({
    name: "示例 · 邀请奖励（未启用）",
    kind: "referral",
    benefit_type: "percent",
    benefit_value: 10,
    badge_label: "邀请有礼",
    referrer_reward_type: "days",
    referrer_reward_value: 30,
  });
  if (!referral.ok) return { error: "seed_referral_invalid", detail: referral.errors };
  created.referral = await insertPromotion(env, referral.value, "draft");

  // ── 4. 自测网关（直接 live；白名单只有管理员，且 mock 不产生真实扣款）──
  if (adminEmail) {
    const gw = normalizeGateway({
      driver: "mock",
      name: "自测网关（仅白名单可见）",
      methods: ["alipay", "wechat"],
      allowed_emails: [adminEmail],
      currency: "CNY",
      fx_rate: 1,
    });
    if (typeof gw === "string") return { error: "seed_gateway_invalid", detail: gw };
    created.gateway = await insertSimpleGateway(env, gw, "live");
  }

  return { created };
}

async function seedOnboarding(env: Env, actor: string): Promise<Record<string, unknown>> {
  if (!(await needsOnboarding(env))) {
    return { seeded: false, reason: "not_eligible" };
  }

  const admin = await env.DB.prepare("SELECT email FROM admin_users ORDER BY id LIMIT 1").first<{
    email: string;
  }>();
  const result = await seedAll(env, String(admin?.email ?? "").trim().toLowerCase());

  // 任何一条不合法都当作代码 bug：不写 marker，留给下一次重试 + 由测试兜住
  if (result.error) return { seeded: false, reason: result.error, detail: result.detail };

  const now = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  )
    .bind(MARK, now, now)
    .run();
  await env.DB.prepare(
    `INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(now, actor, "onboarding_seeded", "seed", JSON.stringify(result.created))
    .run()
    .catch(() => undefined);

  return { seeded: true, created: result.created };
}

export async function handleAdminOnboarding(
  request: Request,
  env: Env,
  actor: string,
): Promise<Response | null> {
  const path = new URL(request.url).pathname.slice("/api/admin".length);
  if (request.method !== "POST" || path !== "/onboarding/seed") return null;
  return json(await seedOnboarding(env, actor));
}
