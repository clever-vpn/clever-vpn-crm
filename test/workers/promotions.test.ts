/**
 * 集成测试：促销两层（优惠码 / 邀请码）跑在真 D1 + 真路由上
 *
 * 要钉住的行为（契约 `clients.md` §2.9）：
 *   - `/plans` 的 `display_price_minor` / `compare_at_price_minor` / `promo_badge` 是**公开**信息；个人应付只给登录用户
 *   - `/quote` 是唯一金额来源：带码折扣、错码拒绝（200 + action:"blocked"，不是 5xx）
 *   - `/orders` 下单时**重新校验**，金额按促销后收，并把 `promotion_id` 落单
 *   - **支付成功才核销**：`redemptions` 只在回调里写，重放不重复
 *   - 邀请码：选填、只在建号那一刻生效、输错静默忽略；被邀请人首单后推荐人拿权益奖励
 */
import { exports as rawExports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import { env } from "./apply-migrations";
import { installFakeCfApi, seedPlatformCreds } from "./fake-cf-api";
import { GIGA } from "../../src/platform/client";

import type { FakeCfApi } from "./fake-cf-api";

const BASE = "https://crm.test";
const CSRF = { "x-crm-request": "1" };
/** 本文件每次运行唯一后缀：避免本地 D1 复用上一次报表用例的固定邮箱/码 */
const RUN = Date.now().toString(36);

/** dev 种子里管理员口令的哈希（`ops@example.com` / `crm-admin-2026`） */
const DEV_PASSWORD_HASH =
  "pbkdf2$sha256$50000$Y2xldmVydnBuLWRldi1zYQ$pNN_GLa4DQySXqMVpf9UB8ETxhsV6Z64uKaqiB190Mo";

const PAYER = "promo-payer@test.com";
const FRIEND = "promo-friend@test.com";
const REFUND_REFERRAL = "refund-referral@test.com";
const REPORT_NEW = `report-new-${RUN}@test.com`;
const REPORT_RENEW = `report-renew-${RUN}@test.com`;
const REPORT_REFUND = `report-refund-${RUN}@test.com`;
const REFERRER = "promo-referrer@test.com";
/** 礼包用例的收件人（网关白名单要一并放行） */
const GIFT_TO = "gift-receiver@test.com";
const GIFT_SIGNUP = "gift-signup@test.com";
const GIFT_NO_SUB = "gift-no-sub@test.com";
/** 礼包规则用例：只送天数 / 送 GB 基准 / 不限量 / 无限期 */
const GIFT_DAYS_ONLY = "gift-days-only@test.com";
const GIFT_GB_BASE = "gift-gb-base@test.com";
const GIFT_UNLIMITED = "gift-unlimited@test.com";
const GIFT_FOREVER = "gift-forever@test.com";
const GIFT_REVIVE = "gift-revive@test.com";
const GIFT_REVIVE_DAYS_ONLY = "gift-revive-days@test.com";
/** 兑换码用例的收件人（网关白名单一并放行） */
const REDEEM_WITH_SUB = "redeem-sub@test.com";
const REDEEM_NEW_USER = "redeem-new@test.com";
const REDEEM_NO_PLAN = "redeem-noplan@test.com";
const REDEEM_BRUTE = "redeem-brute@test.com";
/** 批次码用例 */
const BATCH_A = "batch-a@test.com";
const BATCH_B = "batch-b@test.com";
const BATCH_C = "batch-c@test.com";
const BATCH_COUPON = "batch-coupon@test.com";

const worker = rawExports as unknown as {
  default: { fetch(request: Request): Promise<Response> };
};

let adminCookie = "";
/** 假 cf-api 句柄：礼包用例要断言「平台上的字节到底写没写」 */
let cf: FakeCfApi;

function fetchJson(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...init.headers };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return worker.default.fetch(
    new Request(`${BASE}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );
}

const adminCall = (path: string, init: { method?: string; body?: unknown } = {}) =>
  fetchJson(path, { ...init, headers: { ...CSRF, cookie: adminCookie } });

/** App 侧：Bearer（原生壳口径） */
const appCall = (path: string, token: string, init: { method?: string; body?: unknown } = {}) =>
  fetchJson(path, { ...init, headers: { authorization: `Bearer ${token}` } });

/** 走真实登录：发码（非 production 回显）→ verify */
async function login(email: string, referralCode?: string): Promise<string> {
  const sent = await fetchJson("/api/app/v1/auth/send-code", { method: "POST", body: { email } });
  const { code } = (await sent.json()) as { code?: string };
  expect(code, "非 production 应回显验证码").toBeTruthy();
  const verified = await fetchJson("/api/app/v1/auth/verify", {
    method: "POST",
    body: { email, code, ...(referralCode ? { referral_code: referralCode } : {}) },
  });
  expect(verified.status).toBe(200);
  return ((await verified.json()) as { session_token: string }).session_token;
}

/**
 * 后台建活动并上线。
 *
 * v18 起码不再由后台手填，所以测试里如果指定了 `code`，就在建好活动之后
 * 把那个**指定码**直接写进 `promotion_codes`（只为了断言可读，生产走生成接口）。
 */
async function createPromotion(body: Record<string, unknown>): Promise<number> {
  const { code, targets, ...rest } = body as {
    code?: string;
    targets?: number[];
  } & Record<string, unknown>;
  // v18：没有码的优惠券默认就是「自动生效」（对应 v17 的 code IS NULL）
  const isCoupon = (rest.kind ?? "coupon") === "coupon";
  // v19：自动券必须有角标；默认 `visible:false` —— 展示位只在专门讲展示的用例里开
  const auto = isCoupon && !code && rest.auto_apply !== false;
  const payload = auto
    ? { badge_label: "限时优惠", visible: false, ...rest, auto_apply: true }
    : rest;
  const created = await adminCall("/api/admin/promotions", { method: "POST", body: payload });
  expect(created.status, JSON.stringify(await created.clone().text())).toBe(201);
  const { promotion } = (await created.json()) as { promotion: { id: number } };

  if (typeof code === "string" && code) {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO promotion_codes
         (promotion_id, code, batch_id, max_uses, status, expires_at, note, created_at)
       VALUES (?, ?, NULL, 1000000, 'active', NULL, 'test', ?)`,
    )
      .bind(promotion.id, code, new Date().toISOString())
      .run();
  }

  // 定向活动的名单必须在**上线前**写入（上线时名单为空会被 409 挡住）
  if (Array.isArray(targets) && targets.length) {
    const put = await adminCall(`/api/admin/promotions/${promotion.id}/targets`, {
      method: "PUT",
      body: { customer_ids: targets },
    });
    expect(put.status).toBe(200);
  }

  const published = await adminCall(`/api/admin/promotions/${promotion.id}/publish`, { method: "POST" });
  expect(published.status).toBe(200);
  return promotion.id;
}

/**
 * 直接塞一条订阅（v23 起礼包/兑换码**只加在已有订阅上**，
 * 不再"0 元开户"，所以测试得先让用户有订阅）。
 */
async function grantSub(email: string, planId = "promo_30d"): Promise<void> {
  const c = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`)
    .bind(email)
    .first<{ id: number }>();
  expect(c?.id).toBeTruthy();
  const now = new Date().toISOString();
  // 到期日必须是**未来**：订阅写 now 等于"刚建就过期"，会走到复活那条路（§2.9.6）
  const later = new Date(Date.now() + 30 * 86_400_000).toISOString();
  await env.DB.prepare(
    `INSERT INTO platform_subscriptions (customer_id, plan_id, kind, hold, paid_minor, currency,
       licence_limit, period_term_days, period_quota_gb, line_ids, started_at, expires_at, created_at, updated_at)
     VALUES (?, ?, 'period', 'none', 1200, 'CNY', 1, 30, 100, '[]', ?, ?, ?, ?)`,
  )
    .bind(c!.id, planId, now, later, now, now)
    .run();
}

/** 下单 → 演示收银台 → 模拟支付成功 */
async function payOrder(token: string, planId: string, promoCode?: string): Promise<{ order_code: string; amount_minor: number; pay_url: string }> {
  const quote = await appCall("/api/app/v1/quote", token, {
    method: "POST",
    body: { plan_id: planId, ...(promoCode ? { promo_code: promoCode } : {}) },
  });
  const q = (await quote.json()) as { action: string; payable_minor: number | null; reason: string | null };
  expect(q.action, q.reason ?? "").not.toBe("blocked");

  const created = await appCall("/api/app/v1/orders", token, {
    method: "POST",
    body: {
      plan_id: planId,
      payment_method: "alipay",
      expected_payable_minor: q.payable_minor,
      origin: "web",
      ...(promoCode ? { promo_code: promoCode } : {}),
    },
  });
  expect(created.status).toBe(201);
  const order = (await created.json()) as { order_code: string; pay_url: string; amount_minor: number };

  const paid = await worker.default.fetch(new Request(`${order.pay_url}/paid`, { method: "POST" }));
  expect(paid.status).toBe(200);
  return { order_code: order.order_code, amount_minor: order.amount_minor, pay_url: order.pay_url };
}

beforeAll(async () => {
  // 没有平台时订单就该停在 provisioning（契约行为），但这里要断言「付款后真的生效」，
  // 所以装一个假 cf-api —— 与 payment-flow / settlement 测试同一个做法。
  const cfApi = installFakeCfApi();
  cf = cfApi;
  await seedPlatformCreds(env.DB, cfApi);
  const now = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO admin_users (email, password_hash, totp_enabled, created_at, updated_at)
       VALUES ('ops@example.com', ?, 0, ?, ?)`,
    ).bind(DEV_PASSWORD_HASH, now, now),
    env.DB.prepare(
      `INSERT INTO payment_gateways (driver, name, endpoint, merchant_id, secret_enc, methods,
         mapping, priority, status, currency, allowed_emails, created_at, updated_at)
       VALUES ('mock', '测试网关（演示）', NULL, 'MOCK-P1', NULL, '["alipay"]',
         NULL, 999, 'live', 'CNY', ?, ?, ?)`,
    ).bind(
      JSON.stringify([
        PAYER, FRIEND, REFERRER, REFUND_REFERRAL, REPORT_NEW, REPORT_RENEW, REPORT_REFUND,
        GIFT_TO, GIFT_SIGNUP, GIFT_NO_SUB,
        GIFT_DAYS_ONLY, GIFT_GB_BASE, GIFT_UNLIMITED, GIFT_FOREVER,
        GIFT_REVIVE, GIFT_REVIVE_DAYS_ONLY,
        REDEEM_WITH_SUB, REDEEM_NEW_USER, REDEEM_NO_PLAN, REDEEM_BRUTE,
        BATCH_A, BATCH_B, BATCH_C, BATCH_COUPON,
      ]),
      now,
      now,
    ),
    // 标价 15 元 / 30 元两个周期套餐
    env.DB.prepare(
      `INSERT INTO plans (id, name, kind, price_minor, currency, licence_limit, term_days,
         monthly_quota_gb, traffic_gb, validity_days, line_ids, sales_channels,
         store_product_id, sort_order, status, visibility, created_at, updated_at)
       VALUES ('promo_30d', '月付 · 15 元', 'period', 1500, 'CNY', 1, 30, 100,
         NULL, NULL, '[]', '[{"channel":"web_checkout","methods":["alipay"]}]', '{}', 1, 'active', 'public', ?, ?)`,
    ).bind(now, now),
    env.DB.prepare(
      `INSERT INTO plans (id, name, kind, price_minor, currency, licence_limit, term_days,
         monthly_quota_gb, traffic_gb, validity_days, line_ids, sales_channels,
         store_product_id, sort_order, status, visibility, created_at, updated_at)
       VALUES ('promo_90d', '季付 · 30 元', 'period', 3000, 'CNY', 1, 90, 300,
         NULL, NULL, '[]', '[{"channel":"web_checkout","methods":["alipay"]}]', '{}', 2, 'active', 'public', ?, ?)`,
    ).bind(now, now),
    // 礼包规则用例：不限量周期套餐 / 永久流量包（礼包对它们无计可施）
    env.DB.prepare(
      `INSERT INTO plans (id, name, kind, price_minor, currency, licence_limit, term_days,
         monthly_quota_gb, traffic_gb, validity_days, line_ids, sales_channels,
         store_product_id, sort_order, status, visibility, created_at, updated_at)
       VALUES ('promo_unl', '不限量 · 30 天', 'period', 5000, 'CNY', 1, 30, NULL,
         NULL, NULL, '[]', '[{"channel":"web_checkout","methods":["alipay"]}]', '{}', 3, 'active', 'public', ?, ?)`,
    ).bind(now, now),
    env.DB.prepare(
      `INSERT INTO plans (id, name, kind, price_minor, currency, licence_limit, term_days,
         monthly_quota_gb, traffic_gb, validity_days, line_ids, sales_channels,
         store_product_id, sort_order, status, visibility, created_at, updated_at)
       VALUES ('promo_forever', '永久流量包 · 200GB', 'traffic', 9000, 'CNY', 1, NULL,
         NULL, 200, NULL, '[]', '[{"channel":"web_checkout","methods":["alipay"]}]', '{}', 4, 'active', 'public', ?, ?)`,
    ).bind(now, now),
  ]);

  const loginRes = await fetchJson("/api/admin/login", {
    method: "POST",
    headers: { ...CSRF },
    body: { email: "ops@example.com", password: "crm-admin-2026" },
  });
  expect(loginRes.status).toBe(200);
  adminCookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(adminCookie).toContain("crm_admin=");

  // 邀请活动：被邀请人首单优惠券（5 元），推荐人拿 7 天推荐礼包；
  // 关系层靠 `customers.referral_code`，不是促销码。
  await createPromotion({
    name: "邀请好友",
    kind: "referral",
    badge_label: "邀请好友首单减 5 元",
    benefit_type: "amount",
    benefit_value: 500, // 被邀请人首单折扣
    audience: "new",
    referrer_reward_type: "days",
    referrer_reward_value: 7,
    // 旧的被邀请人礼包字段：服务端会忽略并清空
    referee_reward_type: "days",
    referee_reward_value: 3,
  });
});

describe("后台建活动", () => {
  it("自动活动（无码）：默认草稿，publish 后上线", async () => {
    const created = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: {
        name: "首单立减 3 元",
        kind: "coupon",
        auto_apply: true,
        benefit_type: "amount",
        benefit_value: 300,
        audience: "new",
        badge_label: "首单立减 3 元",
      },
    });
    expect(created.status).toBe(201);
    const { promotion } = (await created.json()) as { promotion: { id: number; status: string } };
    expect(promotion.status).toBe("draft");

    const published = await adminCall(`/api/admin/promotions/${promotion.id}/publish`, { method: "POST" });
    expect(published.status).toBe(200);
  });

  it("非法值一次报全；码由生成接口产出，不会重复", async () => {
    const bad = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: { name: "", benefit_type: "percent", benefit_value: 120 },
    });
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as { errors: string[] };
    expect(body.errors.length).toBeGreaterThan(1);

    // v18：后台不再手填码，唯一性由生成接口 + `promotion_codes.code` 唯一索引兜底
    const promoId = await createPromotion({
      name: "新人券",
      kind: "coupon",
      // v19：自动生效与发码互斥 —— 要发码就必须是凭码活动
      auto_apply: false,
      benefit_type: "amount",
      benefit_value: 300,
      badge_label: "领券立减 3 元",
    });
    const gen = await adminCall(`/api/admin/promotions/${promoId}/codes`, {
      method: "POST",
      body: { count: 5 },
    });
    expect(gen.status).toBe(201);
    const { codes } = (await gen.json()) as { codes: { code: string }[] };
    expect(new Set(codes.map((c) => c.code)).size).toBe(5);

    // 后面的用例要一个已知码：直接写进码表
    await env.DB.prepare(
      `INSERT OR IGNORE INTO promotion_codes
         (promotion_id, code, batch_id, max_uses, status, expires_at, note, created_at)
       VALUES (?, 'NEW300', NULL, 1000000, 'active', NULL, 'test', ?)`,
    )
      .bind(promoId, new Date().toISOString())
      .run();
  });
});

describe("/plans 的促销展示位", () => {
  type PlanItem = {
    plan_id: string;
    display_price_minor: number;
    compare_at_price_minor: number | null;
    promo_badge: string | null;
    action: string;
  };

  it("匿名也能看角标 + 活动价（含人群前缀），但列表不给应付字段", async () => {
    const res = await fetchJson("/api/app/v1/plans");
    const items = (await res.json()) as PlanItem[];
    const plan = items.find((p) => p.plan_id === "promo_30d");
    expect(plan?.action).toBe("login_required");
    // 匿名不知道访客是不是新客 ⇒ 按"该人群最优情形"算，条件写进前缀
    expect(plan?.promo_badge).toBe("限新用户 · 首单立减 3 元");
    expect(plan?.display_price_minor).toBe(1200);
    expect(plan?.compare_at_price_minor).toBe(1500);
    // 应付 = 卡片价；列表不再给第二个数字
    expect(plan).not.toHaveProperty("payable_minor");
  });

  it("登录后：新客看到的活动价就是实付", async () => {
    const token = await login(PAYER);
    const res = await appCall("/api/app/v1/plans", token);
    const items = (await res.json()) as PlanItem[];
    const plan = items.find((p) => p.plan_id === "promo_30d");
    expect(plan?.action).toBe("buy");
    // 1500 − 300：定价页写的价就是实付，与 /quote 必须一模一样
    expect(plan?.display_price_minor).toBe(1200);
    const q = (await (await appCall("/api/app/v1/quote", token, {
      method: "POST",
      body: { plan_id: "promo_30d" },
    })).json()) as { payable_minor: number | null };
    expect(q.payable_minor).toBe(1200);
  });

  it("凭码券是站外渠道：把 visible 传成 true 也不进定价页", async () => {
    const id = await createPromotion({
      name: "博主专属",
      kind: "coupon",
      auto_apply: false,
      visible: true, // 会被服务端强制落成 0
      benefit_type: "amount",
      benefit_value: 800,
      limit_plan_ids: ["promo_90d"],
      badge_label: "博主立减 8 元",
    });
    await adminCall(`/api/admin/promotions/${id}/publish`, { method: "POST" });

    const items = (await (await fetchJson("/api/app/v1/plans")).json()) as PlanItem[];
    const plan = items.find((p) => p.plan_id === "promo_90d");
    expect(plan?.promo_badge).not.toContain("博主");
  });

  it("定向券只对名单里的登录用户展示：匿名与名单外都看不到", async () => {
    const inList = "targeted-in@test.com";
    const outsider = "targeted-out@test.com";
    const inToken = await login(inList);
    const outToken = await login(outsider);
    const idOf = async (email: string): Promise<number> => {
      const row = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`)
        .bind(email)
        .first<{ id: number }>();
      expect(row?.id, `客户应存在：${email}`).toBeTruthy();
      return row!.id;
    };

    await createPromotion({
      name: "受邀专享",
      kind: "coupon",
      auto_apply: true,
      visible: true,
      audience: "specific",
      benefit_type: "amount",
      benefit_value: 900,
      badge_label: "受邀立减 9 元",
      targets: [await idOf(inList)],
    });

    // ① 匿名：定向券不出现（他们仍然会看到"限新用户"那条，但绝不是"受邀"）
    const anon = (await (await fetchJson("/api/app/v1/plans")).json()) as PlanItem[];
    for (const plan of anon) {
      expect(plan.promo_badge ?? "").not.toContain("受邀");
    }

    // ② 名单外：同样的原价（走新客券的那条 1200），没有"受邀"
    const out = (await (await appCall("/api/app/v1/plans", outToken)).json()) as PlanItem[];
    const outPlan = out.find((p) => p.plan_id === "promo_30d");
    expect(outPlan?.promo_badge ?? "").not.toContain("受邀");
    expect(outPlan?.display_price_minor).toBe(1200);

    // ③ 名单内：看到"仅限指定用户"角标，1500 − 900 = 600，与 /quote 一致
    const mine = (await (await appCall("/api/app/v1/plans", inToken)).json()) as PlanItem[];
    const myPlan = mine.find((p) => p.plan_id === "promo_30d");
    expect(myPlan?.promo_badge).toBe("仅限指定用户 · 受邀立减 9 元");
    expect(myPlan?.display_price_minor).toBe(600);
    expect(myPlan?.compare_at_price_minor).toBe(1500);

    const q = (await (await appCall("/api/app/v1/quote", inToken, {
      method: "POST",
      body: { plan_id: "promo_30d" },
    })).json()) as { payable_minor: number | null; discount_minor: number };
    expect(q.discount_minor).toBe(900);
    expect(q.payable_minor).toBe(600);
  });

  it("定向券名单为空：不能上线", async () => {
    const created = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: {
        name: "空名单定向券",
        kind: "coupon",
        auto_apply: true,
        audience: "specific",
        benefit_type: "amount",
        benefit_value: 900,
        badge_label: "受邀立减 9 元",
      },
    });
    expect(created.status).toBe(201);
    const { promotion } = (await created.json()) as { promotion: { id: number } };

    const published = await adminCall(`/api/admin/promotions/${promotion.id}/publish`, {
      method: "POST",
    });
    expect(published.status).toBe(409);
    expect(((await published.json()) as { error: string }).error).toBe("promotion_targets_empty");
  });
});

describe("自动生效与发码互斥（v19）", () => {
  it("自动券没有角标 → 建不出来（它是唯一的曝光入口）", async () => {
    const res = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: {
        name: "无名氏",
        kind: "coupon",
        auto_apply: true,
        benefit_type: "amount",
        benefit_value: 100,
        badge_label: "",
      },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { errors: string[] };
    expect(body.errors.join()).toContain("角标");
  });

  it("自动生效的活动不能发码（门已经对所有人开了）", async () => {
    const id = await createPromotion({
      name: "全站立减",
      kind: "coupon",
      auto_apply: true,
      visible: true,
      benefit_type: "amount",
      benefit_value: 200,
      badge_label: "全站立减 2 元",
    });
    const res = await adminCall(`/api/admin/promotions/${id}/codes`, {
      method: "POST",
      body: { count: 1 },
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("promotion_auto_apply");
  });
});

describe("/quote：唯一的金额来源", () => {
  it("带码：给出 discount 明细，应付已扣减", async () => {
    const token = await login(PAYER);
    const res = await appCall("/api/app/v1/quote", token, {
      method: "POST",
      body: { plan_id: "promo_30d", promo_code: "new300" }, // 大小写不敏感
    });
    expect(res.status).toBe(200);
    const q = (await res.json()) as {
      action: string;
      payable_minor: number;
      discount_minor: number;
      discount_label: string | null;
      promo_code: string | null;
    };
    expect(q.action).not.toBe("blocked");
    expect(q.discount_minor).toBe(300);
    expect(q.payable_minor).toBe(1200);
    expect(q.discount_label).toContain("−¥3.00");
    expect(q.promo_code).toBe("NEW300");
  });

  it("错码：200 + action=blocked + 整句理由（不是 5xx）", async () => {
    const token = await login(PAYER);
    for (const code of ["NOPE", "NEW300X"]) {
      const res = await appCall("/api/app/v1/quote", token, {
        method: "POST",
        body: { plan_id: "promo_30d", promo_code: code },
      });
      expect(res.status).toBe(200);
      const q = (await res.json()) as { action: string; reason: string; payable_minor: number };
      expect(q.action).toBe("blocked");
      expect(q.reason.length).toBeGreaterThan(0);
      // `payable_minor` 恒在（int），blocked 时只是无意义 —— 不返回 null
      expect(typeof q.payable_minor).toBe("number");
    }
  });

  it("0 元单直接被拒（任何网关都收不了）", async () => {
    // 100% off 的活动
    await createPromotion({
      code: "FREE100",
      name: "全免券",
      kind: "coupon",
      benefit_type: "percent",
      benefit_value: 100,
      limit_plan_ids: ["promo_90d"],
    });
    const token = await login(PAYER);
    const res = await appCall("/api/app/v1/quote", token, {
      method: "POST",
      body: { plan_id: "promo_90d", promo_code: "FREE100" },
    });
    const q = (await res.json()) as { action: string; reason: string };
    expect(q.action).toBe("blocked");
    expect(q.reason).toContain("抵扣全部金额");
  });
});

describe("/orders + 支付回调", () => {
  it("按促销后金额收钱，订单落 promotion_id / discount_minor", async () => {
    const token = await login(PAYER);
    const order = await payOrder(token, "promo_30d", "NEW300");
    expect(order.amount_minor).toBe(1200);

    const row = await env.DB.prepare(
      `SELECT amount_minor, discount_minor, promotion_id, entry, status FROM orders WHERE code = ?`,
    )
      .bind(order.order_code)
      .first<{ amount_minor: number; discount_minor: number; promotion_id: number; entry: string; status: string }>();
    expect(row?.amount_minor).toBe(1200);
    expect(row?.discount_minor).toBe(300);
    expect(row?.promotion_id).toBeGreaterThan(0);
    // `origin` 已从契约删除，订单的 entry 列不再由客户端填
    expect(row?.entry).toBeNull();
    expect(row?.status).toBe("active");
  });

  it("核销只在支付成功后写，且回调重放不重复", async () => {
    await createPromotion({
      code: "ONCE",
      name: "核销测试券",
      kind: "coupon",
      benefit_type: "amount",
      benefit_value: 200,
    });

    const token = await login(PAYER);
    const order = await payOrder(token, "promo_30d", "ONCE");
    expect(order.amount_minor).toBe(1300);

    const countFor = async (): Promise<number> => {
      const row = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM redemptions r
          JOIN orders o ON o.id = r.order_id
         WHERE o.customer_id = (SELECT id FROM customers WHERE email = ?)`,
      )
        .bind(PAYER)
        .first<{ n: number }>();
      return Number(row?.n ?? 0);
    };
    const before = await countFor();
    expect(before).toBe(2); // 两个用码的订单各一条

    // 重放同一个回调：订单已 active ⇒ 直接应答，不重复核销
    const replay = await worker.default.fetch(new Request(`${order.pay_url}/paid`, { method: "POST" }));
    expect(replay.status).toBe(200);
    expect(await countFor()).toBe(before);
  });

  it("订单详情可按单号查（只限自己的单）", async () => {
    const token = await login(PAYER);
    const list = await appCall("/api/app/v1/orders", token);
    const { items } = (await list.json()) as { items: { order_code: string }[] };
    expect(items.length).toBeGreaterThan(0);

    const code = items[0]!.order_code;
    const detail = await appCall(`/api/app/v1/orders/${code}`, token);
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as {
      order_code: string;
      status: string;
      amount_minor: number;
      discount_minor: number;
    };
    expect(body.order_code).toBe(code);
    expect(body.status).not.toBe("pending");
    // 订阅不再嵌在订单里；需要就单独取（一个对象一个来源）
    const sub = await appCall("/api/app/v1/subscription", token);
    expect(((await sub.json()) as { status: string }).status).toBe("active");

    // 别人的单查不到（不允许拿单号枚举）
    const otherToken = await login("promo-other@test.com");
    const denied = await appCall(`/api/app/v1/orders/${code}`, otherToken);
    expect(denied.status).toBe(404);
  });

  it("同一个码本人只能用一次（per-customer 上限）", async () => {
    const token = await login(PAYER);
    const res = await appCall("/api/app/v1/quote", token, {
      method: "POST",
      body: { plan_id: "promo_30d", promo_code: "NEW300" },
    });
    const q = (await res.json()) as { action: string; reason: string };
    expect(q.action).toBe("blocked");
    expect(q.reason).toContain("已经用过");
  });
});

describe("邀请码（关系层）", () => {
  it("建号时带码 → 建立关系；码不存在/自邀一律静默忽略", async () => {
    // 推荐人先注册，拿到自己的码
    const referrerToken = await login(REFERRER);
    const me = (await (await appCall("/api/app/v1/me", referrerToken)).json()) as {
      referral: { code: string; invited: number; reward_days: number; reward_gb: number };
    };
    expect(me.referral.code).toBeTruthy();
    const code = me.referral.code;

    // 好友带码注册
    const friendToken = await login(FRIEND, code.toLowerCase());
    const rel = await env.DB.prepare(
      `SELECT referrer_id, code, rewarded_at FROM referrals
        WHERE customer_id = (SELECT id FROM customers WHERE email = ?)`,
    )
      .bind(FRIEND)
      .first<{ referrer_id: number; code: string; rewarded_at: string | null }>();
    expect(rel?.code).toBe(code);
    expect(rel?.rewarded_at).toBeNull();

    // 不存在的码：照样能登录（选填字段不能挡注册）
    const other = await login("promo-other@test.com", "NOSUCHCODE");
    expect(other).toBeTruthy();
    // 已注册用户再传码：忽略，不报错
    expect(await login(FRIEND, "NOSUCHCODE")).toBeTruthy();
    // 自己邀自己：忽略
    const selfRel = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM referrals WHERE customer_id = referrer_id`,
    ).first<{ n: number }>();
    expect(selfRel?.n).toBe(0);
  });

  it("被邀请人首单自动用券；支付后推荐人拿一份推荐礼包（不是直接改订阅），领了才到账", async () => {
    // 推荐人先有订阅（没有订阅的人卡是"可见但领不了"，见下一条用例）
    await grantSub(REFERRER);
    const referrer = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`)
      .bind(REFERRER)
      .first<{ id: number }>();
    const before = await env.DB.prepare(
      `SELECT expires_at FROM platform_subscriptions WHERE customer_id = ?`,
    )
      .bind(referrer!.id)
      .first<{ expires_at: string }>();

    const friendToken = await login(FRIEND);

    // 被邀请人：首单折扣必须同时出现在定价页和 /quote，不能只在结账时冒出来
    const quote = (await (await appCall("/api/app/v1/quote", friendToken, {
      method: "POST",
      body: { plan_id: "promo_30d" },
    })).json()) as { discount_minor: number; payable_minor: number; promo_code: string | null };
    expect(quote.discount_minor).toBe(500);
    expect(quote.promo_code).toBeNull();
    const plans = (await (await appCall("/api/app/v1/plans", friendToken)).json()) as {
      plan_id: string;
      promo_badge: string | null;
      display_price_minor: number;
    }[];
    const plan = plans.find((p) => p.plan_id === "promo_30d");
    expect(plan?.promo_badge ?? "").toContain("邀请好友");
    expect(plan?.display_price_minor).toBe(quote.payable_minor);

    // 好友付款（首单）⇒ 只发推荐人卡，**不动推荐人的订阅**
    await payOrder(friendToken, "promo_30d");

    const order = await env.DB.prepare(
      `SELECT discount_minor FROM orders
        WHERE customer_id = (SELECT id FROM customers WHERE email = ?)
        ORDER BY id DESC LIMIT 1`,
    )
      .bind(FRIEND)
      .first<{ discount_minor: number }>();
    expect(order?.discount_minor).toBe(500);

    const afterPay = await env.DB.prepare(
      `SELECT expires_at FROM platform_subscriptions WHERE customer_id = ?`,
    )
      .bind(referrer!.id)
      .first<{ expires_at: string }>();
    expect(afterPay!.expires_at).toBe(before!.expires_at); // 没被偷偷改

    const card = await env.DB.prepare(
      `SELECT id, state FROM referral_rewards WHERE referrer_id = ?`,
    )
      .bind(referrer!.id)
      .first<{ id: number; state: string }>();
    expect(card?.state).toBe("pending");

    // 货架上能看到这张卡（与礼包同一个列表）
    const referrerToken = await login(REFERRER);
    const shelf = (await (await appCall("/api/app/v1/me/gifts", referrerToken)).json()) as {
      items: { type: string; reward_id: number | null; state: string }[];
      available_count: number;
    };
    const item = shelf.items.find((x) => x.type === "referral_reward");
    expect(item?.state).toBe("available");
    expect(item?.reward_id).toBe(card!.id);

    // 自己点领取 ⇒ 这才 +7 天
    const claim = await appCall(`/api/app/v1/me/rewards/${card!.id}/claim`, referrerToken, {
      method: "POST",
    });
    expect(claim.status).toBe(200);
    const claimed = (await claim.json()) as { ok: boolean; state: string };
    expect(claimed.ok).toBe(true);
    expect(claimed.state).toBe("granted");

    const afterClaim = await env.DB.prepare(
      `SELECT expires_at FROM platform_subscriptions WHERE customer_id = ?`,
    )
      .bind(referrer!.id)
      .first<{ expires_at: string }>();
    const gained = (Date.parse(afterClaim!.expires_at) - Date.parse(before!.expires_at)) / 86_400_000;
    expect(gained).toBe(7);

    // 再领一次 ⇒ already_claimed（幂等，不是错误）
    const again = (await (
      await appCall(`/api/app/v1/me/rewards/${card!.id}/claim`, referrerToken, { method: "POST" })
    ).json()) as { ok: boolean; state: string };
    expect(again.ok).toBe(false);
    expect(again.state).toBe("already_claimed");

    const panel = (await (await appCall("/api/app/v1/me", referrerToken)).json()) as {
      referral: { invited: number; reward_days: number };
    };
    expect(panel.referral.invited).toBe(1);
    expect(panel.referral.reward_days).toBe(7);

    // ── 被邀请人不再另发礼包：他只拿首单优惠券 ──
    const friendId = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`)
      .bind(FRIEND)
      .first<{ id: number }>();
    const friendCard = await env.DB.prepare(
      `SELECT id FROM referral_rewards WHERE referrer_id = ? AND role = 'referee'`,
    )
      .bind(friendId!.id)
      .first<{ id: number }>();
    expect(friendCard).toBeNull();
  });

  it("同一时间只允许一个生效邀请活动", async () => {
    const created = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: {
        name: "第二档邀请",
        kind: "referral",
        badge_label: "邀请好友首单减 3 元",
        benefit_type: "amount",
        benefit_value: 300,
        referrer_reward_type: "days",
        referrer_reward_value: 3,
      },
    });
    expect(created.status).toBe(201);
    const { promotion } = (await created.json()) as { promotion: { id: number } };
    const published = await adminCall(`/api/admin/promotions/${promotion.id}/publish`, {
      method: "POST",
    });
    expect(published.status).toBe(409);
    expect(((await published.json()) as { error: string }).error).toBe(
      "promotion_referral_active",
    );
  });

  it("邀请效果：已邀请 / 已首单 / 首单券已用 / 推荐礼包", async () => {
    const row = await env.DB.prepare(
      `SELECT id FROM promotions WHERE kind = 'referral' AND status = 'active' LIMIT 1`,
    ).first<{ id: number }>();
    const res = await adminCall(`/api/admin/promotions/${row!.id}/referrals`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      stats: {
        bound: number;
        first_paid: number;
        discount_used: number;
        gifts_pending: number;
        gifts_claimed: number;
        gift_days: number;
      };
      rows: {
        referee_email: string;
        referrer_email: string;
        discount_used: boolean;
        gift_state: string | null;
      }[];
    };
    expect(body.stats).toMatchObject({
      bound: 1,
      first_paid: 1,
      discount_used: 1,
      gifts_pending: 0,
      gifts_claimed: 1,
      gift_days: 7,
    });
    expect(body.rows[0]?.referee_email).toBe(FRIEND);
    expect(body.rows[0]?.referrer_email).toBe(REFERRER);
    expect(body.rows[0]?.discount_used).toBe(true);
    expect(body.rows[0]?.gift_state).toBe("claimed");

    // 列表行也带汇总，运营不用点进去才知道效果
    const list = (await (await adminCall("/api/admin/promotions")).json()) as {
      promotions: {
        id: number;
        referral_stats?: { bound: number; first_paid: number; gifts_claimed: number };
      }[];
    };
    expect(list.promotions.find((p) => p.id === row!.id)?.referral_stats).toMatchObject({
      bound: 1,
      first_paid: 1,
      gifts_claimed: 1,
    });
  });

  it("首单支付后退款：不恢复首单资格", async () => {
    const ref = await env.DB.prepare(`SELECT referral_code FROM customers WHERE email = ?`)
      .bind(REFERRER)
      .first<{ referral_code: string }>();
    const email = REFUND_REFERRAL;
    const token = await login(email, ref!.referral_code);

    // 首单用了邀请券
    await payOrder(token, "promo_30d");
    const order = await env.DB.prepare(
      `SELECT id FROM orders
        WHERE customer_id = (SELECT id FROM customers WHERE email = ?)
        ORDER BY id DESC LIMIT 1`,
    )
      .bind(email)
      .first<{ id: number }>();
    await env.DB.prepare(`UPDATE orders SET status = 'refunded' WHERE id = ?`)
      .bind(order!.id)
      .run();

    // 已发的推荐礼包不追回
    const relation = await env.DB.prepare(
      `SELECT id FROM referrals WHERE customer_id = (SELECT id FROM customers WHERE email = ?)`,
    )
      .bind(email)
      .first<{ id: number }>();
    const gift = await env.DB.prepare(
      `SELECT id, state FROM referral_rewards WHERE referral_id = ? AND role = 'referrer'`,
    )
      .bind(relation!.id)
      .first<{ id: number; state: string }>();
    expect(gift?.state).toBe("pending");

    // 退款不恢复：邀请券（500）不能再出现，最多只有普通券
    const quote = (await (await appCall("/api/app/v1/quote", token, {
      method: "POST",
      body: { plan_id: "promo_30d" },
    })).json()) as { discount_minor: number; promo_code: string | null };
    expect(quote.promo_code).toBeNull();
    expect(quote.discount_minor).toBeLessThan(500);
  });

  it("没有生效邀请活动：邀请码静默忽略，不建关系", async () => {
    const active = await env.DB.prepare(
      `SELECT id FROM promotions WHERE kind = 'referral' AND status = 'active' LIMIT 1`,
    ).first<{ id: number }>();
    const ended = await adminCall(`/api/admin/promotions/${active!.id}/end`, { method: "POST" });
    expect(ended.status).toBe(200);

    const ref = await env.DB.prepare(`SELECT referral_code FROM customers WHERE email = ?`)
      .bind(REFERRER)
      .first<{ referral_code: string }>();
    const email = "after-end-referral@test.com";
    await login(email, ref!.referral_code);
    const relation = await env.DB.prepare(
      `SELECT 1 AS x FROM referrals WHERE customer_id = (SELECT id FROM customers WHERE email = ?)`,
    )
      .bind(email)
      .first<{ x: number }>();
    expect(relation).toBeNull();
  });

  it("没绑定邀请关系的人：没有邀请折扣", async () => {
    // 邀请折扣靠关系生效，不是匿名码；没绑定的人照原价，promo_code 也为空
    const token = await login("promo-invitee-quote@test.com", undefined);
    const res = await appCall("/api/app/v1/quote", token, {
      method: "POST",
      body: { plan_id: "promo_30d" },
    });
    const q = (await res.json()) as {
      promo_code: string | null;
      discount_minor: number;
      payable_minor: number;
    };
    expect(q.promo_code).toBeNull();
    // 可能有普通新客券，但绝不能是邀请的 500 分折扣
    expect(q.discount_minor).toBeLessThan(500);
  });
});

/**
 * 礼包（契约 `docs/contracts/app-crm/promotion.md` §2.9.6）
 *
 * 要钉住的是"**权益**这条线"：一次领取 = 一行核销 + 订阅参数真的变了，
 * 重复领取不发第二次，**而且一张订单都不产生**（礼包不走购买流程）。
 *
 * 入口只有一个：用户自己在货架上点领取。**没有"管理员代领"**
 * （`/api/admin/promotions/{id}/grant` 已删除），所以这些用例都走 App 端点。
 */
describe("礼包（gift）", () => {
  const customerIdOf = async (email: string): Promise<number> => {
    const row = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`)
      .bind(email)
      .first<{ id: number }>();
    expect(row, `客户应存在：${email}`).toBeTruthy();
    return row!.id;
  };

  const snapshotOf = async (customerId: number) =>
    env.DB.prepare(
      `SELECT expires_at, period_extra_gb FROM platform_subscriptions WHERE customer_id = ?`,
    )
      .bind(customerId)
      .first<{ expires_at: string | null; period_extra_gb: number | null }>();

  it("用户自己领：加天数加流量、写 gift 变更、**不建订单**、再领被挡", async () => {
    const promoId = await createPromotion({
      name: "国庆礼包",
      kind: "gift",
      audience: "all",
      rewards: { days: 7, gb: 5 },
      cooldown_hours: 24,
    });

    const email = GIFT_TO;
    const token = await login(email);
    await payOrder(token, "promo_30d"); // 先造一个有效订阅
    const customerId = await customerIdOf(email);

    const before = await snapshotOf(customerId);
    expect(before?.expires_at).toBeTruthy();

    const granted = await claimGift(promoId, token);
    expect(granted.status).toBe(200);
    const result = (await granted.json()) as { ok: boolean; state: string };
    expect(result.ok).toBe(true);
    expect(result.state).toBe("granted");

    // ① 订阅参数真的变了：+7 天、+5 GB
    const after = await snapshotOf(customerId);
    expect((Date.parse(after!.expires_at!) - Date.parse(before!.expires_at!)) / 86_400_000).toBe(7);
    expect(after!.period_extra_gb).toBe((before!.period_extra_gb ?? 0) + 5);

    // ② 凭证是**核销行**（含活动快照），不是订单 —— 礼包没走购买流程
    const redemption = await env.DB.prepare(
      `SELECT order_id, settled_at, granted_json, promotion_snapshot
         FROM redemptions WHERE customer_id = ? AND promotion_id = ?`,
    )
      .bind(customerId, promoId)
      .first<{
        order_id: number | null;
        settled_at: string | null;
        granted_json: string;
        promotion_snapshot: string | null;
      }>();
    expect(redemption).toBeTruthy();
    expect(redemption!.order_id).toBeNull();
    expect(redemption!.settled_at).toBeTruthy();
    expect(JSON.parse(redemption!.granted_json)).toEqual({ days: 7, gb: 5 });
    // 快照留住"当时这份礼包长什么样"（活动事后改名也不影响凭证）
    expect(JSON.parse(redemption!.promotion_snapshot!).name).toBe("国庆礼包");

    // ③ 变更留痕：action = gift，detail 里带得上核销行
    const change = await env.DB.prepare(
      `SELECT action, detail FROM subscription_changes WHERE customer_id = ? ORDER BY id DESC LIMIT 1`,
    )
      .bind(customerId)
      .first<{ action: string; detail: string }>();
    expect(change?.action).toBe("gift");
    expect(JSON.parse(change!.detail).promotion_id).toBe(promoId);

    // ④ 再领一次：本人次数用完 ⇒ 挡住（already_claimed），权益不再增加
    const again = await claimGift(promoId, token);
    const againBody = (await again.json()) as { ok: boolean; state: string };
    expect(againBody.ok).toBe(false);
    expect(againBody.state).toBe("already_claimed");

    const same = await snapshotOf(customerId);
    expect(same!.expires_at).toBe(after!.expires_at);

    // 礼包**一张订单都不该产生**（包括 0 元的）
    const orders = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND source = 'gift'`,
    )
      .bind(customerId)
      .first<{ n: number }>();
    expect(Number(orders?.n ?? 0)).toBe(0);
  });

  it("没有订阅：不发、给理由、不留任何痕迹", async () => {
    const promoId = await createPromotion({
      name: "空订阅礼包",
      kind: "gift",
      audience: "all",
      rewards: { days: 3 },
    });

    const email = GIFT_NO_SUB;
    const token = await login(email); // 只注册，不买
    const customerId = await customerIdOf(email);

    const res = await claimGift(promoId, token);
    const body = (await res.json()) as { ok: boolean; state: string; result_text: string };
    expect(body.ok).toBe(false);
    expect(body.state).toBe("not_applicable");
    expect(body.result_text).toContain("套餐");

    // 没发出去就**一行都不该留**（占位会挡住他以后再领）
    const rows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM redemptions WHERE customer_id = ? AND promotion_id = ?`,
    )
      .bind(customerId, promoId)
      .first<{ n: number }>();
    expect(Number(rows?.n ?? 0)).toBe(0);
  });

  it("礼包不能用 audience=new：发布被 409 拦住", async () => {
    const created = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: {
        name: "新人礼包",
        kind: "gift",
        audience: "new",
        rewards: { gb: 2 },
      },
    });
    expect(created.status).toBe(201);
    const { promotion } = (await created.json()) as { promotion: { id: number } };

    const published = await adminCall(`/api/admin/promotions/${promotion.id}/publish`, {
      method: "POST",
    });
    expect(published.status).toBe(409);
    expect(((await published.json()) as { error: string }).error).toBe(
      "promotion_gift_audience_new",
    );
  });

  const subRow = async (customerId: number) => {
    const row = await env.DB.prepare(
      `SELECT platform_customer_id, expires_at, period_quota_gb, period_extra_gb,
              traffic_total_gb, traffic_remaining_gb, traffic_synced_at
         FROM platform_subscriptions WHERE customer_id = ?`,
    )
      .bind(customerId)
      .first<{
        platform_customer_id: number | null;
        expires_at: string | null;
        period_quota_gb: number | null;
        period_extra_gb: number | null;
        traffic_total_gb: number | null;
        traffic_remaining_gb: number | null;
        traffic_synced_at: string | null;
      }>();
    expect(row).toBeTruthy();
    return row!;
  };

  /** 平台侧余额，换算成 GB */
  const platformGb = (platformId: number) => {
    const c = cf.customers.get(platformId);
    return c?.traffic_balance === null || c?.traffic_balance === undefined
      ? null
      : c.traffic_balance / GIGA;
  };

  /** 礼包**没有第三条路**：用户在货架上自己点领取（管理员不代领）。 */
  const claimGift = (promoId: number, token: string) =>
    appCall(`/api/app/v1/me/gifts/${promoId}/claim`, token, { method: "POST" });

  it("只送天数：只改到期日，**绝不碰平台流量**（已用掉的不还回去）", async () => {
    const promoId = await createPromotion({
      name: "纯延期礼包",
      kind: "gift",
      audience: "all",
      rewards: { days: 7 },
    });

    const token = await login(GIFT_DAYS_ONLY);
    await payOrder(token, "promo_30d");
    const customerId = await customerIdOf(GIFT_DAYS_ONLY);

    const before = await subRow(customerId);
    const pid = before.platform_customer_id!;

    // 用户已经用掉 60GB：平台只剩 40；本地缓存故意留一个离谱的旧值 100
    cf.customers.get(pid)!.traffic_balance = 40 * GIGA;
    await env.DB.prepare(
      `UPDATE platform_subscriptions SET traffic_remaining_gb = 100 WHERE customer_id = ?`,
    )
      .bind(customerId)
      .run();

    expect(((await (await claimGift(promoId, token)).json()) as { ok: boolean }).ok).toBe(true);

    // 平台一点没动 —— 旧实现会写 `额度 + 池子` = 100，等于把用掉的 60 还回去
    expect(platformGb(pid)).toBe(40);

    const after = await subRow(customerId);
    expect((Date.parse(after.expires_at!) - Date.parse(before.expires_at!)) / 86_400_000).toBe(7);
    expect(after.period_extra_gb).toBe(before.period_extra_gb ?? 0);
    expect(after.traffic_remaining_gb).toBe(100); // 缓存也没被"顺手"改掉
  });

  it("只送流量：基数取**平台真实剩余**，不是本地缓存", async () => {
    const promoId = await createPromotion({
      name: "纯加量礼包",
      kind: "gift",
      audience: "all",
      rewards: { gb: 5 },
    });

    const token = await login(GIFT_GB_BASE);
    await payOrder(token, "promo_30d");
    const customerId = await customerIdOf(GIFT_GB_BASE);
    const before = await subRow(customerId);
    const pid = before.platform_customer_id!;

    cf.customers.get(pid)!.traffic_balance = 40 * GIGA;
    await env.DB.prepare(
      `UPDATE platform_subscriptions SET traffic_remaining_gb = 100 WHERE customer_id = ?`,
    )
      .bind(customerId)
      .run();

    await claimGift(promoId, token);

    // 40 + 5 = 45；如果用缓存（100）去加就会变成 105 —— 那是凭空造流量
    expect(platformGb(pid)).toBe(45);

    const after = await subRow(customerId);
    expect(after.period_extra_gb).toBe((before.period_extra_gb ?? 0) + 5);
    expect(after.traffic_remaining_gb).toBe(45); // 缓存跟着对齐真值
    expect(after.expires_at).toBe(before.expires_at); // 不碰到期日
  });

  it("不限量套餐不收 GB：直接拒绝，连台账都不留", async () => {
    const promoId = await createPromotion({
      name: "加量礼包（对不限量无意义）",
      kind: "gift",
      audience: "all",
      rewards: { gb: 5 },
    });

    const token = await login(GIFT_UNLIMITED);
    await payOrder(token, "promo_unl");
    const customerId = await customerIdOf(GIFT_UNLIMITED);
    expect((await subRow(customerId)).period_quota_gb).toBeNull(); // 确认是不限量

    const body = (await (await claimGift(promoId, token)).json()) as {
      ok: boolean;
      result_text: string;
    };
    expect(body.ok).toBe(false);
    expect(body.result_text).toContain("不适用");

    const rows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM redemptions WHERE customer_id = ? AND promotion_id = ?`,
    )
      .bind(customerId, promoId)
      .first<{ n: number }>();
    expect(Number(rows?.n ?? 0)).toBe(0);
  });

  it("无限期（永久流量包）不收天数：不发放，订阅一点没动", async () => {
    const promoId = await createPromotion({
      name: "延期礼包（对永久包无意义）",
      kind: "gift",
      audience: "all",
      rewards: { days: 7 },
    });

    const token = await login(GIFT_FOREVER);
    await payOrder(token, "promo_forever");
    const customerId = await customerIdOf(GIFT_FOREVER);

    const before = await subRow(customerId);
    expect(before.expires_at).toBeNull(); // 确认是永久

    const body = (await (await claimGift(promoId, token)).json()) as {
      ok: boolean;
      result_text: string;
    };
    expect(body.ok).toBe(false);
    expect(body.result_text).toContain("不适用");

    expect((await subRow(customerId)).traffic_total_gb).toBe(before.traffic_total_gb);
  });
  it("过期订阅 ⇒ 复活：到期日从**今天**算、旧额度作废、残值清零", async () => {
    const promoId = await createPromotion({
      name: "复活礼包",
      kind: "gift",
      audience: "expired",
      rewards: { days: 7, gb: 20 },
    });

    const token = await login(GIFT_REVIVE);
    await payOrder(token, "promo_30d");
    const customerId = await customerIdOf(GIFT_REVIVE);
    const pid = (await subRow(customerId)).platform_customer_id!;

    // 造一个"用过、已过期"的人：到期日在一个月前、池子里还剩 5 GB、当时付了 1200
    const past = new Date(Date.now() - 30 * 86_400_000).toISOString();
    await env.DB.prepare(
      `UPDATE platform_subscriptions
          SET expires_at = ?, period_extra_gb = 5, paid_minor = 1200
        WHERE customer_id = ?`,
    )
      .bind(past, customerId)
      .run();
    cf.customers.get(pid)!.traffic_balance = 3 * GIGA; // 平台只剩 3 GB

    const res = (await (await claimGift(promoId, token)).json()) as { ok: boolean };
    expect(res.ok).toBe(true);

    const after = await subRow(customerId);
    // ① 从**今天**算 7 天 —— 不是"过期日 + 7 天"（那样领完还是过期）
    const days = (Date.parse(after.expires_at!) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    // ② 旧额度作废：拿到的就是礼包那 20 GB（3 + 20 = 23 是错的）
    expect(after.period_extra_gb).toBe(20);
    expect(after.traffic_remaining_gb).toBe(20);
    expect(platformGb(pid)).toBe(20);
    // ③ 残值清零：成交价归 0，不能拿去抵换购
    const paid = await env.DB.prepare(
      `SELECT paid_minor FROM platform_subscriptions WHERE customer_id = ?`,
    )
      .bind(customerId)
      .first<{ paid_minor: number }>();
    expect(paid!.paid_minor).toBe(0);

    // ④ 台账仍然是一条 gift（凭证可查）
    const change = await env.DB.prepare(
      `SELECT action FROM subscription_changes WHERE customer_id = ? ORDER BY id DESC LIMIT 1`,
    )
      .bind(customerId)
      .first<{ action: string }>();
    expect(change?.action).toBe("gift");
  });

  it("过期订阅 + 礼包只有天数 ⇒ 领不了，且一行都不留", async () => {
    const promoId = await createPromotion({
      name: "只送天数的复活礼包",
      kind: "gift",
      audience: "expired",
      rewards: { days: 7 },
    });

    const token = await login(GIFT_REVIVE_DAYS_ONLY);
    await payOrder(token, "promo_30d");
    const customerId = await customerIdOf(GIFT_REVIVE_DAYS_ONLY);
    await env.DB.prepare(`UPDATE platform_subscriptions SET expires_at = ? WHERE customer_id = ?`)
      .bind(new Date(Date.now() - 86_400_000).toISOString(), customerId)
      .run();

    const res = (await (await claimGift(promoId, token)).json()) as {
      ok: boolean;
      state: string;
      result_text: string;
    };
    expect(res.ok).toBe(false);
    expect(res.state).toBe("not_applicable");
    expect(res.result_text).toContain("天数与流量");

    const rows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM redemptions WHERE customer_id = ? AND promotion_id = ?`,
    )
      .bind(customerId, promoId)
      .first<{ n: number }>();
    expect(Number(rows?.n ?? 0)).toBe(0);
  });
});

/**
 * 兑换码（契约 §2.9.7）
 *
 * 要钉住的：码错/用完/重复/限流都不抛 5xx（一律 200 + reason），
 * 以及**没有订阅的新客能用载体套餐 0 元开户** —— 这正是「发码领 7 天」的主场景。
 */
describe("兑换码", () => {
  const customerIdOf = async (email: string): Promise<number> => {
    const row = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`)
      .bind(email)
      .first<{ id: number }>();
    expect(row, `客户应存在：${email}`).toBeTruthy();
    return row!.id;
  };

  const redeem = (token: string, code: string) =>
    appCall("/api/app/v1/redeem", token, { method: "POST", body: { code } });

  /** 隐藏套餐 = 后台赠送专用（契约：绝不出现在 /plans） */
  const insertHiddenPlan = async (id: string, termDays: number) => {
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO plans (id, name, kind, price_minor, currency, licence_limit, term_days,
         monthly_quota_gb, line_ids, sort_order, status, visibility, created_at, updated_at)
       VALUES (?, ?, 'period', 0, 'CNY', 1, ?, 20, '[]', 900, 'active', 'hidden', ?, ?)`,
    )
      .bind(id, `体验 ${termDays} 天`, termDays, now, now)
      .run();
  };

  it("有订阅：加权益 + 核销一行；重复兑被挡；码错不抛 5xx", async () => {
    const promoId = await createPromotion({
      name: "国庆福利",
      kind: "gift",
      visible: false,
      code: "GUOQING7",
      audience: "all",
      rewards: { days: 3, gb: 1 },
      max_uses: 100,
    });

    const email = REDEEM_WITH_SUB;
    const token = await login(email);
    await payOrder(token, "promo_30d");
    const customerId = await customerIdOf(email);

    const before = await env.DB.prepare(
      `SELECT expires_at FROM platform_subscriptions WHERE customer_id = ?`,
    )
      .bind(customerId)
      .first<{ expires_at: string }>();

    // 大小写不敏感（用户手输常是小写）
    const ok = await redeem(token, "guoqing7");
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      ok: boolean;
      state: string;
      title: string | null;
      result_text: string;
      applied: { days: number; gb: number };
    };
    expect(body.ok).toBe(true);
    expect(body.state).toBe("granted");
    expect(body.title).toBe("国庆福利");
    expect(body.result_text).toContain("已到账");
    expect(body.applied.days).toBe(3);

    const after = await env.DB.prepare(
      `SELECT expires_at, period_extra_gb FROM platform_subscriptions WHERE customer_id = ?`,
    )
      .bind(customerId)
      .first<{ expires_at: string; period_extra_gb: number }>();
    expect((Date.parse(after!.expires_at) - Date.parse(before!.expires_at)) / 86_400_000).toBe(3);

    // 凭证是核销行（`order_id` 为空 —— 礼包不走购买流程），码用量也靠它计
    const used = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM redemptions
        WHERE customer_id = ? AND promotion_id = ? AND settled_at IS NOT NULL`,
    )
      .bind(customerId, promoId)
      .first<{ n: number }>();
    expect(Number(used?.n ?? 0)).toBe(1);

    // 同一人再兑一次 ⇒ 每人次数用完（默认 1），仍然是 200 + reason
    const again = await redeem(token, "GUOQING7");
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as { ok: boolean; result_text: string };
    expect(againBody.ok).toBe(false);
    expect(againBody.result_text).toBeTruthy();

    // 不存在的码：200 + reason（不是 404/500），且**不泄露**"码不存在"与"已结束"的区别
    const bad = await redeem(token, "NOSUCHCODE");
    expect(bad.status).toBe(200);
    const badBody = (await bad.json()) as { ok: boolean; result_text: string };
    expect(badBody.ok).toBe(false);
    expect(badBody.result_text).toContain("兑换码");
  });

  it("新客没有订阅：领不了，明确让他先有套餐，且不生成订阅/订单", async () => {
    // v23 删除"载体套餐 + 0 元开户"（契约 §2.9.7）：礼包只加在已有订阅上。
    // 想给没买过的人一份权益，是「免费试用」或「优惠券」的事。
    await insertHiddenPlan("trial_7d", 30);
    await createPromotion({
      name: "新人 7 天体验",
      kind: "gift",
      visible: false,
      code: "TRY7DAYS",
      audience: "all",
      rewards: { days: 7 },
      max_uses: 50,
    });

    const email = REDEEM_NEW_USER;
    const token = await login(email);
    const customerId = await customerIdOf(email);

    const res = await redeem(token, "TRY7DAYS");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; result_text: string };
    expect(body.ok).toBe(false);
    expect(body.result_text).toContain("套餐");

    // 关键：**什么都没发生** —— 没有订阅、没有订单
    const sub = await env.DB.prepare(
      `SELECT 1 AS x FROM platform_subscriptions WHERE customer_id = ?`,
    )
      .bind(customerId)
      .first<{ x: number }>();
    expect(sub).toBeNull();
    const order = await env.DB.prepare(`SELECT 1 AS x FROM orders WHERE customer_id = ?`)
      .bind(customerId)
      .first<{ x: number }>();
    expect(order).toBeNull();
  });

  it("没有订阅、也没有任何套餐：200 + 理由，且不生成订单", async () => {
    await createPromotion({
      name: "无载体礼包",
      kind: "gift",
      visible: false,
      code: "NOPLAN99",
      audience: "all",
      rewards: { days: 3 },
    });

    const email = REDEEM_NO_PLAN;
    const token = await login(email);
    const customerId = await customerIdOf(email);

    const res = await redeem(token, "NOPLAN99");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; result_text: string };
    expect(body.ok).toBe(false);
    expect(body.result_text).toContain("套餐");

    const rows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM redemptions WHERE customer_id = ?`,
    )
      .bind(customerId)
      .first<{ n: number }>();
    expect(Number(rows?.n ?? 0)).toBe(0);
  });

  it("猜码过频：超过 5 次失败返回 429（带 Retry-After）", async () => {
    const token = await login(REDEEM_BRUTE);
    for (let i = 0; i < 5; i += 1) {
      const r = await redeem(token, `WRONG${i}XX`);
      expect(r.status).toBe(200);
    }
    const blocked = await redeem(token, "WRONG9XX");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
    const body = (await blocked.json()) as { error: { code: string } };
    expect(body.error.code).toBe("too_many_attempts");
  });

  it("未登录：401（不暴露码是否存在）", async () => {
    const res = await fetchJson("/api/app/v1/redeem", { method: "POST", body: { code: "GUOQING7" } });
    expect(res.status).toBe(401);
  });
});

/**
 * 批次码（契约 §2.9.7）：一个活动 N 个码，一码一人。
 *
 * 要钉住的是"**码本身是一行数据**"带来的三件事：
 * 生成一批、按码统计用量、单独作废。
 */
describe("批次码", () => {
  const genCodes = (promoId: number, count: number, extra: Record<string, unknown> = {}) =>
    adminCall(`/api/admin/promotions/${promoId}/codes`, {
      method: "POST",
      body: { count, ...extra },
    });

  it("无码礼包不能发码：409，明确让复制为有码礼包", async () => {
    const promoId = await createPromotion({
      name: "无码礼包",
      kind: "gift",
      audience: "all",
      rewards: { days: 1 },
    });
    const res = await genCodes(promoId, 1);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("promotion_no_code_gift");
  });

  it("生成 10 个码：唯一、可列、用量从 0 开始", async () => {
    const promoId = await createPromotion({
      name: "渠道批次礼包",
      kind: "gift",
      visible: false,
      audience: "all",
      rewards: { days: 1 },
    });

    const res = await genCodes(promoId, 10, { prefix: "TG" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { codes: { id: number; code: string }[]; requested: number };
    expect(body.codes).toHaveLength(10);
    expect(new Set(body.codes.map((c) => c.code)).size).toBe(10);
    expect(body.codes.every((c) => c.code.startsWith("TG"))).toBe(true);

    const listed = (await (await adminCall(`/api/admin/promotions/${promoId}/codes`)).json()) as {
      codes: { code: string; used: number; status: string }[];
    };
    expect(listed.codes).toHaveLength(10);
    expect(listed.codes.every((c) => c.used === 0 && c.status === "active")).toBe(true);
  });

  it("一码一人：同一个码第二个人兑不了（但不同码可以）", async () => {
    const promoId = await createPromotion({
      name: "批次兑换码",
      kind: "gift",
      visible: false,
      audience: "all",
      rewards: { days: 2 },
    });
    const { codes } = (await (await genCodes(promoId, 2)).json()) as {
      codes: { id: number; code: string }[];
    };

    // 先登录（账号这时才存在），再补一条订阅：v23 兑换码只加在已有订阅上
    const a = await login(BATCH_A);
    await grantSub(BATCH_A);
    const ok1 = await appCall("/api/app/v1/redeem", a, { method: "POST", body: { code: codes[0]!.code } });
    expect(((await ok1.json()) as { ok: boolean }).ok).toBe(true);

    // 同一个人换一个码再兑：仍可（活动 max_uses_per_customer 默认 1 ⇒ 被挡）
    // 所以这里换**另一个人**用同一个码 —— 应当因为"码已用完"被拒
    const b = await login(BATCH_B);
    await grantSub(BATCH_B);
    const reuse = await appCall("/api/app/v1/redeem", b, { method: "POST", body: { code: codes[0]!.code } });
    expect(reuse.status).toBe(200);
    const reused = (await reuse.json()) as { ok: boolean; result_text: string };
    expect(reused.ok).toBe(false);
    expect(reused.result_text).toContain("领完");

    // 用第二个码就应该成功
    const ok2 = await appCall("/api/app/v1/redeem", b, { method: "POST", body: { code: codes[1]!.code } });
    expect(((await ok2.json()) as { ok: boolean }).ok).toBe(true);

    // 用量能对上
    const listed = (await (await adminCall(`/api/admin/promotions/${promoId}/codes`)).json()) as {
      codes: { code: string; used: number }[];
    };
    expect(listed.codes.map((c) => c.used)).toEqual([1, 1]);
  });

  it("作废：作废后立即失效", async () => {
    const promoId = await createPromotion({
      name: "作废测试",
      kind: "gift",
      visible: false,
      audience: "all",
      rewards: { days: 1 },
    });
    const { codes } = (await (await genCodes(promoId, 1)).json()) as {
      codes: { id: number; code: string }[];
    };

    const revoke = await adminCall(`/api/admin/promotions/${promoId}/codes/${codes[0]!.id}`, {
      method: "DELETE",
    });
    expect(revoke.status).toBe(200);

    const token = await login(BATCH_C);
    const res = await appCall("/api/app/v1/redeem", token, {
      method: "POST",
      body: { code: codes[0]!.code },
    });
    const body = (await res.json()) as { ok: boolean };
    expect(body.ok).toBe(false);
  });

  it("优惠券也能用批次码结账（一码一人，用量记在码上）", async () => {
    const promoId = await createPromotion({
      name: "渠道大额券",
      kind: "coupon",
      // v19：要发码就必须是凭码活动（自动生效与发码互斥）
      auto_apply: false,
      benefit_type: "amount",
      // 要比自动活动更划算，否则会命中自动活动（多活动取更优）
      benefit_value: 500,
      audience: "all",
    });
    const { codes } = (await (await genCodes(promoId, 1)).json()) as {
      codes: { id: number; code: string }[];
    };

    const token = await login(BATCH_COUPON);
    const quote = await appCall("/api/app/v1/quote", token, {
      method: "POST",
      body: { plan_id: "promo_30d", promo_code: codes[0]!.code },
    });
    const q = (await quote.json()) as { action: string; payable_minor: number; reason: string };
    expect(q.action, q.reason).not.toBe("blocked");
    expect(q.payable_minor).toBe(1000); // 1500 - 500

    // 走完整下单 + 支付，核销后码的用量应为 1
    await payOrder(token, "promo_30d", codes[0]!.code);
    const listed = (await (await adminCall(`/api/admin/promotions/${promoId}/codes`)).json()) as {
      codes: { used: number }[];
    };
    expect(listed.codes[0]?.used).toBe(1);
  });
});

/**
 * 「后台代领」这个需求**不存在**。
 *
 * 删掉的不是一个按钮，是整条路：礼包只能由用户自己在货架上点领取
 * （`POST /me/gifts/{id}/claim`）。管理员想"给他一份"，
 * 做法是建一条定向礼包 —— 它只会出现在被点名那位客户的货架上。
 */
describe("没有「管理员代领」这条路", () => {
  it("`POST /promotions/{id}/grant` 已不是端点：调它只会 404", async () => {
    const res = await adminCall(`/api/admin/promotions/1/grant`, {
      method: "POST",
      body: { customer_ids: [1] },
    });
    expect(res.status).toBe(404);
  });
});

/**
 * 价格模型：**用户看到的价 = 他要付的价**（契约 §2.9.3）
 *
 * 两条硬约束都由服务端兜住，不靠前端自觉：
 *   1. 自动券必须上墙 —— 不能"隐藏着但仍然扣钱"；
 *   2. 券不设总名额 —— 抢完导致价格回升，等于看到 12 付 15。
 */
describe("价格模型（§2.9.3）", () => {
  it("自动券传 visible:false 也落成 1，并且真的带角标出现在定价页", async () => {
    const res = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: {
        name: "想藏起来的券",
        kind: "coupon",
        auto_apply: true,
        benefit_type: "amount",
        benefit_value: 999, // 比已有的新客券更划算，保证它成为定价页上那条
        audience: "all",
        badge_label: "全场立减 9.99 元",
        visible: false, // 会被服务端忽略
      },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { promotion: { id: number } };
    const row = await env.DB.prepare(`SELECT visible FROM promotions WHERE id = ?`)
      .bind(body.promotion.id)
      .first<{ visible: number }>();
    expect(row?.visible).toBe(1);

    // 上线后才出现在定价页（新建默认 draft）
    const published = await adminCall(`/api/admin/promotions/${body.promotion.id}/publish`, {
      method: "POST",
    });
    expect(published.status).toBe(200);

    // 定价页确实能看到它（角标就是"凭什么"）
    const plans = (await (await fetchJson("/api/app/v1/plans")).json()) as {
      plan_id: string;
      promo_badge: string | null;
    }[];
    expect(plans.find((p) => p.plan_id === "promo_30d")?.promo_badge).toContain("全场立减 9.99 元");
  });

  it("券不设总名额：带 max_uses 直接拒绝", async () => {
    const res = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: {
        name: "限前 100 人",
        kind: "coupon",
        auto_apply: true,
        benefit_type: "amount",
        benefit_value: 100,
        audience: "all",
        badge_label: "限时",
        max_uses: 100,
      },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { errors: string[] };
    expect(body.errors.join("")).toContain("券不限量");
  });

  it("礼包仍然可以设总名额（0 元权益，先到先得）", async () => {
    const res = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: {
        name: "限量礼包",
        kind: "gift",
        audience: "all",
        rewards: { days: 3 },
        max_uses: 50,
      },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { promotion: { id: number } };
    const row = await env.DB.prepare(`SELECT max_uses FROM promotions WHERE id = ?`)
      .bind(body.promotion.id)
      .first<{ max_uses: number | null }>();
    expect(row?.max_uses).toBe(50);
  });
});

/**
 * 发布即冻结：草稿可编辑、发布后规则只读；码只在发布后生成；改规则 = 复制为新草稿。
 *
 * 这一组钉住的是**状态与闸门**，不是文案：
 *   draft → publish → active → end
 *   草稿没有码；发布后才有码；发布后 PATCH 一律 409。
 */
describe("发布即冻结", () => {
  async function createDraft(body: Record<string, unknown>): Promise<number> {
    const created = await adminCall("/api/admin/promotions", { method: "POST", body });
    expect(created.status, JSON.stringify(await created.clone().text())).toBe(201);
    return ((await created.json()) as { promotion: { id: number } }).promotion.id;
  }

  const draftCoupon = () =>
    createDraft({
      name: "草稿券",
      kind: "coupon",
      auto_apply: true,
      benefit_type: "amount",
      benefit_value: 300,
      audience: "all",
      badge_label: "立减 3 元",
    });

  it("草稿可改；发布后 PATCH 返回 409", async () => {
    const id = await draftCoupon();
    const patchedDraft = await adminCall(`/api/admin/promotions/${id}`, {
      method: "PATCH",
      body: { name: "改名后的草稿" },
    });
    expect(patchedDraft.status).toBe(200);

    const published = await adminCall(`/api/admin/promotions/${id}/publish`, { method: "POST" });
    expect(published.status).toBe(200);

    const patchedPublished = await adminCall(`/api/admin/promotions/${id}`, {
      method: "PATCH",
      body: { name: "发布后再改" },
    });
    expect(patchedPublished.status).toBe(409);
    expect(((await patchedPublished.json()) as { error: string }).error).toBe("promotion_published");
  });

  it("草稿不能生成码；发布后才能", async () => {
    const id = await createDraft({
      name: "凭码草稿",
      kind: "coupon",
      auto_apply: false,
      benefit_type: "amount",
      benefit_value: 300,
      audience: "all",
    });

    const onDraft = await adminCall(`/api/admin/promotions/${id}/codes`, {
      method: "POST",
      body: { count: 2 },
    });
    expect(onDraft.status).toBe(409);
    expect(((await onDraft.json()) as { error: string }).error).toBe("promotion_not_published");

    await adminCall(`/api/admin/promotions/${id}/publish`, { method: "POST" });
    const afterPublish = await adminCall(`/api/admin/promotions/${id}/codes`, {
      method: "POST",
      body: { count: 2 },
    });
    expect(afterPublish.status).toBe(201);
  });

  it("复制为新草稿：规则复制、码与核销不带，定向名单一起复制", async () => {
    const sourceId = await createPromotion({
      name: "渠道专属",
      kind: "coupon",
      auto_apply: false,
      benefit_type: "amount",
      benefit_value: 800,
      audience: "specific",
      badge_label: "渠道立减 8 元",
      targets: [await login("freeze-target@test.com").then(async () => {
        const row = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`)
          .bind("freeze-target@test.com")
          .first<{ id: number }>();
        return row!.id;
      })],
    });
    const gen = await adminCall(`/api/admin/promotions/${sourceId}/codes`, {
      method: "POST",
      body: { count: 2 },
    });
    expect(gen.status).toBe(201);

    const duplicated = await adminCall(`/api/admin/promotions/${sourceId}/duplicate`, { method: "POST" });
    expect(duplicated.status).toBe(201);
    const copy = (await duplicated.json()) as {
      promotion: { id: number; name: string; status: string; auto_apply: boolean; audience: string };
    };
    expect(copy.promotion.id).not.toBe(sourceId);
    expect(copy.promotion.status).toBe("draft");
    expect(copy.promotion.auto_apply).toBe(false);
    expect(copy.promotion.name).toContain("副本");

    // 码不复制
    const copiedCodes = (await (await adminCall(
      `/api/admin/promotions/${copy.promotion.id}/codes`,
    )).json()) as { codes: unknown[] };
    expect(copiedCodes.codes).toHaveLength(0);

    // 名单复制
    const copiedTargets = (await (await adminCall(
      `/api/admin/promotions/${copy.promotion.id}/targets`,
    )).json()) as { customers: { email: string }[] };
    expect(copiedTargets.customers.map((c) => c.email)).toContain("freeze-target@test.com");
  });

  it("延期只能往后；没有结束时间不能延期", async () => {
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const later = new Date(Date.now() + 14 * 86_400_000).toISOString();
    const id = await createPromotion({
      name: "限时券",
      kind: "coupon",
      auto_apply: true,
      benefit_type: "amount",
      benefit_value: 300,
      audience: "all",
      badge_label: "限时 3 元",
      ends_at: future,
    });

    const ok = await adminCall(`/api/admin/promotions/${id}/extend`, {
      method: "POST",
      body: { ends_at: later },
    });
    expect(ok.status).toBe(200);

    const shorter = await adminCall(`/api/admin/promotions/${id}/extend`, {
      method: "POST",
      body: { ends_at: new Date(Date.now() + 86_400_000).toISOString() },
    });
    expect(shorter.status).toBe(400);

    const noEnd = await createPromotion({
      name: "长期券",
      kind: "coupon",
      auto_apply: true,
      benefit_type: "amount",
      benefit_value: 300,
      audience: "all",
      badge_label: "长期 3 元",
    });
    const rejected = await adminCall(`/api/admin/promotions/${noEnd}/extend`, {
      method: "POST",
      body: { ends_at: later },
    });
    expect(rejected.status).toBe(409);
  });

  it("礼包加名额只能调大；不限名额不需要加", async () => {
    const id = await createPromotion({
      name: "限量礼包",
      kind: "gift",
      audience: "all",
      rewards: { days: 3 },
      max_uses: 10,
    });
    const ok = await adminCall(`/api/admin/promotions/${id}/supply`, {
      method: "POST",
      body: { max_uses: 20 },
    });
    expect(ok.status).toBe(200);
    const row = await env.DB.prepare(`SELECT max_uses FROM promotions WHERE id = ?`)
      .bind(id)
      .first<{ max_uses: number }>();
    expect(row?.max_uses).toBe(20);

    const smaller = await adminCall(`/api/admin/promotions/${id}/supply`, {
      method: "POST",
      body: { max_uses: 5 },
    });
    expect(smaller.status).toBe(400);

    const unlimited = await createPromotion({
      name: "不限量礼包",
      kind: "gift",
      audience: "all",
      rewards: { days: 3 },
      max_uses: null,
    });
    const rejected = await adminCall(`/api/admin/promotions/${unlimited}/supply`, {
      method: "POST",
      body: { max_uses: 50 },
    });
    expect(rejected.status).toBe(409);
  });

  it("整批作废：只作废这个批次里可用的码，再作废返回 404", async () => {
    const id = await createPromotion({
      name: "批次止损券",
      kind: "coupon",
      auto_apply: false,
      benefit_type: "amount",
      benefit_value: 300,
      audience: "all",
    });
    const gen = await adminCall(`/api/admin/promotions/${id}/codes`, {
      method: "POST",
      body: { count: 5 },
    });
    const { batch_id } = (await gen.json()) as { batch_id: string };

    const revoked = await adminCall(`/api/admin/promotions/${id}/codes/revoke`, {
      method: "POST",
      body: { batch_id },
    });
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { revoked: number }).revoked).toBe(5);

    const listed = (await (await adminCall(`/api/admin/promotions/${id}/codes`)).json()) as {
      codes: { status: string }[];
    };
    expect(listed.codes.every((c) => c.status === "revoked")).toBe(true);

    const again = await adminCall(`/api/admin/promotions/${id}/codes/revoke`, {
      method: "POST",
      body: { batch_id },
    });
    expect(again.status).toBe(404);
  });
});

/**
 * 营销报表：只读聚合。
 *
 * 这里只钉口径，不重复测前端：
 *   - 时间窗按 settled_at；
 *   - 新客/续费按订单支付时是否付过钱；
 *   - 退款冲减实收但不撤销核销/让利；
 *   - 礼包只有核销；测试来源不计。
 */
describe("营销报表", () => {
  interface ReportRow {
    id: number;
    name: string;
    kind: string;
    status: string;
    redemptions: number;
    orders: number;
    revenue_minor: number;
    discount_minor: number;
    new_orders: number;
    renew_orders: number;
    new_share: number | null;
    renew_share: number | null;
  }
  interface Report {
    totals: {
      redemptions: number;
      orders: number;
      revenue_minor: number;
      discount_minor: number;
      new_orders: number;
      renew_orders: number;
      discount_ratio: number | null;
    };
    promotions: ReportRow[];
  }

  const window = () => {
    const now = Date.now();
    return {
      since: new Date(now - 60 * 60 * 1000).toISOString(),
      until: new Date(now + 60 * 60 * 1000).toISOString(),
    };
  };

  const reportOf = async (since?: string, until?: string): Promise<Report> => {
    const q = new URLSearchParams();
    if (since) q.set("since", since);
    if (until) q.set("until", until);
    const res = await adminCall(`/api/admin/marketing/report?${q}`);
    expect(res.status).toBe(200);
    return (await res.json()) as Report;
  };

  it("券活动：核销 / 订单 / 实收 / 让利 / 新客与续费都进报表", async () => {
    const code = `REPORT-NEW-${RUN.toUpperCase()}`;
    const promoId = await createPromotion({
      name: "报表新客券",
      code,
      benefit_type: "amount",
      benefit_value: 1000,
      audience: "all",
    });

    // 续费客户：先直接落一笔历史真实购买，再用券
    const renewToken = await login(REPORT_RENEW);
    const renew = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`)
      .bind(REPORT_RENEW)
      .first<{ id: number }>();
    const priorAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await env.DB.prepare(
      `INSERT INTO orders
         (code, customer_id, plan_id, kind, plan_snapshot, amount_minor, currency,
          discount_minor, source, payment_method, status, paid_at, created_at, updated_at)
       VALUES (?, ?, 'promo_30d', 'period', '{}', 1500, 'CNY', 0, 'purchase', 'manual',
               'paid', ?, ?, ?)`,
    )
      .bind(`REPORT-PRIOR-${RUN}`, renew!.id, priorAt, priorAt, priorAt)
      .run();

    const newToken = await login(REPORT_NEW);
    const paid = await payOrder(newToken, "promo_30d", code); // 新客 => 首单
    await payOrder(renewToken, "promo_30d", code); // 有历史购买 => 续费
    // 测试网关落的是 source=mock；报表把 mock 当测试单排除，这里显式改成真实购买
    await env.DB.prepare(`UPDATE orders SET source = 'purchase' WHERE promotion_id = ?`)
      .bind(promoId)
      .run();

    const w = window();
    const report = await reportOf(w.since, w.until);
    const row = report.promotions.find((p) => p.id === promoId);
    expect(row).toMatchObject({
      redemptions: 2,
      orders: 2,
      new_orders: 1,
      renew_orders: 1,
    });
    expect(row!.revenue_minor).toBeGreaterThan(0);
    expect(row!.discount_minor).toBe(2000);
    expect(row!.new_share).toBe(0.5);
    expect(row!.renew_share).toBe(0.5);
    expect(paid.amount_minor).toBeGreaterThan(0);
  });

  it("礼包：只有核销，没有订单/实收/让利，占比为 null", async () => {
    const promoId = await createPromotion({
      name: "报表礼包",
      kind: "gift",
      audience: "all",
      rewards: { days: 1, gb: 0 },
    });
    const token = await login(GIFT_TO);
    const claim = await appCall(`/api/app/v1/me/gifts/${promoId}/claim`, token, {
      method: "POST",
    });
    expect(claim.status).toBe(200);

    const w = window();
    const report = await reportOf(w.since, w.until);
    const row = report.promotions.find((p) => p.id === promoId);
    expect(row).toMatchObject({
      redemptions: 1,
      orders: 0,
      revenue_minor: 0,
      discount_minor: 0,
      new_orders: 0,
      renew_orders: 0,
      new_share: null,
      renew_share: null,
    });
  });

  it("退款：冲减实收，但不撤销核销/让利", async () => {
    const code = `REPORT-REFUND-${RUN.toUpperCase()}`;
    const promoId = await createPromotion({
      name: "报表退款券",
      code,
      benefit_type: "amount",
      benefit_value: 1000,
      audience: "all",
    });
    const token = await login(REPORT_REFUND);
    const paid = await payOrder(token, "promo_30d", code);
    await env.DB.prepare(`UPDATE orders SET source = 'purchase' WHERE code = ?`)
      .bind(paid.order_code)
      .run();
    const order = await env.DB.prepare(`SELECT id FROM orders WHERE code = ?`)
      .bind(paid.order_code)
      .first<{ id: number }>();
    await env.DB.prepare(
      `UPDATE orders SET status = 'refunded', refunded_minor = amount_minor WHERE id = ?`,
    )
      .bind(order!.id)
      .run();

    const w = window();
    const report = await reportOf(w.since, w.until);
    const row = report.promotions.find((p) => p.id === promoId);
    expect(row).toMatchObject({
      redemptions: 1,
      orders: 1,
      revenue_minor: 0,
      discount_minor: 1000,
      new_orders: 1,
      renew_orders: 0,
    });
  });

  it("窗口外归零；草稿不出现；已结束出现", async () => {
    const code = `REPORT-WINDOW-${RUN.toUpperCase()}`;
    const promoId = await createPromotion({
      name: "报表窗口券",
      code,
      benefit_type: "amount",
      benefit_value: 1000,
      audience: "all",
    });
    const token = await login(REPORT_NEW);
    await payOrder(token, "promo_30d", code);
    await env.DB.prepare(`UPDATE orders SET source = 'purchase' WHERE promotion_id = ?`)
      .bind(promoId)
      .run();

    const w = window();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const futureEnd = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const outside = await reportOf(future, futureEnd);
    expect(outside.promotions.find((p) => p.id === promoId)).toMatchObject({
      redemptions: 0,
      orders: 0,
      revenue_minor: 0,
    });

    const draft = await adminCall("/api/admin/promotions", {
      method: "POST",
      body: {
        name: "报表草稿",
        kind: "coupon",
        benefit_type: "amount",
        benefit_value: 100,
      },
    });
    expect(draft.status).toBe(201);
    const draftId = ((await draft.json()) as { promotion: { id: number } }).promotion.id;
    const withDraft = await reportOf(w.since, w.until);
    expect(withDraft.promotions.some((p) => p.id === draftId)).toBe(false);

    const ended = await adminCall(`/api/admin/promotions/${promoId}/end`, { method: "POST" });
    expect(ended.status).toBe(200);
    const withEnded = await reportOf(w.since, w.until);
    const endedRow = withEnded.promotions.find((p) => p.id === promoId);
    expect(endedRow?.status).toBe("ended");
  });

  it("测试来源不计入", async () => {
    const code = `REPORT-SOURCE-${RUN.toUpperCase()}`;
    const promoId = await createPromotion({
      name: "报表来源券",
      code,
      benefit_type: "amount",
      benefit_value: 1000,
      audience: "all",
    });
    const token = await login(REPORT_REFUND);
    const paid = await payOrder(token, "promo_30d", code);
    await env.DB.prepare(`UPDATE orders SET source = 'mock' WHERE code = ?`)
      .bind(paid.order_code)
      .run();

    const w = window();
    const report = await reportOf(w.since, w.until);
    expect(report.promotions.find((p) => p.id === promoId)).toMatchObject({
      redemptions: 0,
      orders: 0,
      revenue_minor: 0,
    });
  });

  it("非法窗口返回 400", async () => {
    const res = await adminCall(
      `/api/admin/marketing/report?since=${encodeURIComponent(new Date().toISOString())}&until=${encodeURIComponent(new Date(0).toISOString())}`,
    );
    expect(res.status).toBe(400);
  });

  it("邀请活动出现在报表里；至少有一笔被邀请人首单", async () => {
    const referralPromo = await env.DB.prepare(
      `SELECT id FROM promotions WHERE kind = 'referral' AND status IN ('active','ended')
        ORDER BY id DESC LIMIT 1`,
    ).first<{ id: number }>();
    await env.DB.prepare(`UPDATE orders SET source = 'purchase' WHERE promotion_id = ?`)
      .bind(referralPromo!.id)
      .run();
    const w = window();
    const report = await reportOf(w.since, w.until);
    const referral = report.promotions.find((p) => p.kind === "referral");
    expect(referral).toBeDefined();
    expect(referral!.orders).toBeGreaterThanOrEqual(1);
  });
});
