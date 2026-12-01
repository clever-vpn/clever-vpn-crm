/**
 * 集成测试：后台「概览」聚合（`GET /api/admin/overview`）
 *
 * 钉住的是**口径**，不是 SQL 写法：
 *   1. 窗口按 `paid_at` / `created_at` 过滤，窗口外不算；
 *   2. mock / test / sandbox 订单不算收入，退款按 `refunds.at` 扣；
 *   3. 有效订阅 = 总数 − 冻结 − 到期 − 流量耗尽（与 `statusOf` 同序）；
 *   4. 即将到期只列 7 天内、当前**生效中**的（冻结的不提醒续费）。
 */
import { exports as rawExports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import { env } from "./apply-migrations";

const BASE = "https://crm.test";
const CSRF = { "x-crm-request": "1" };
const DEV_PASSWORD_HASH =
  "pbkdf2$sha256$50000$Y2xldmVydnBuLWRldi1zYQ$pNN_GLa4DQySXqMVpf9UB8ETxhsV6Z64uKaqiB190Mo";
const PLAN_ID = "ov_plan_30d";

const worker = rawExports as unknown as {
  default: { fetch(request: Request): Promise<Response> };
};

let cookie = "";
/** 测试用窗口：now±1 小时，避免测试机时区/跨零点影响 */
let since = "";
let until = "";
let expiresSoon = "";
let frozenExpiresSoon = "";

function call(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}) {
  const headers: Record<string, string> = { ...CSRF };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.auth !== false && cookie) headers.cookie = cookie;
  return worker.default.fetch(
    new Request(`${BASE}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );
}

const overview = (query = "") => call(`/api/admin/overview${query}`);

/** 建一个客户，返回 id（直接写库，绕开 API 的 created_at=now） */
async function seedCustomer(email: string, createdAt: string): Promise<number> {
  const res = await env.DB.prepare(
    `INSERT INTO customers (uuid, email, status, created_at) VALUES (?, ?, 'active', ?)`,
  )
    .bind(crypto.randomUUID(), email, createdAt)
    .run();
  return Number(res.meta.last_row_id ?? 0);
}

interface SubSeed {
  customerId: number;
  expiresAt: string | null;
  hold?: string;
  trafficRemaining?: number | null;
  kind?: string;
}

async function seedSubscription(seed: SubSeed): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO platform_subscriptions
       (customer_id, plan_id, kind, hold, traffic_remaining_gb, paid_minor, currency,
        licence_limit, expires_at, started_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1500, 'CNY', 1, ?, ?, ?, ?)`,
  )
    .bind(
      seed.customerId,
      PLAN_ID,
      seed.kind ?? "period",
      seed.hold ?? "none",
      seed.trafficRemaining ?? null,
      seed.expiresAt,
      now,
      now,
      now,
    )
    .run();
}

interface OrderSeed {
  code: string;
  customerId: number;
  amountMinor: number;
  status: string;
  source?: string;
  paidAt: string | null;
}

async function seedOrder(seed: OrderSeed): Promise<number> {
  const now = new Date().toISOString();
  const res = await env.DB.prepare(
    `INSERT INTO orders
       (code, customer_id, plan_id, kind, plan_snapshot, amount_minor, currency, source,
        payment_method, status, paid_at, created_at, updated_at)
     VALUES (?, ?, ?, 'period', '{}', ?, 'CNY', ?, 'alipay', ?, ?, ?, ?)`,
  )
    .bind(
      seed.code,
      seed.customerId,
      PLAN_ID,
      seed.amountMinor,
      seed.source ?? "purchase",
      seed.status,
      seed.paidAt,
      now,
      now,
    )
    .run();
  return Number(res.meta.last_row_id ?? 0);
}

beforeAll(async () => {
  const now = new Date();
  since = new Date(now.getTime() - 3_600_000).toISOString();
  until = new Date(now.getTime() + 3_600_000).toISOString();
  expiresSoon = new Date(now.getTime() + 2 * 86_400_000).toISOString();
  frozenExpiresSoon = new Date(now.getTime() + 2 * 86_400_000).toISOString();

  const stamp = now.toISOString();
  await env.DB.prepare(
    `INSERT INTO admin_users (email, password_hash, totp_enabled, created_at, updated_at)
     VALUES ('ops@example.com', ?, 0, ?, ?)`,
  )
    .bind(DEV_PASSWORD_HASH, stamp, stamp)
    .run();

  const login = await call("/api/admin/login", {
    method: "POST",
    auth: false,
    body: { email: "ops@example.com", password: "crm-admin-2026" },
  });
  expect(login.status).toBe(200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(cookie).toContain("crm_admin=");

  await env.DB.prepare(
    `INSERT INTO plans (id, name, kind, price_minor, currency, licence_limit, term_days,
       monthly_quota_gb, line_ids, sales_channels, store_product_id, sort_order, status,
       visibility, created_at, updated_at)
     VALUES (?, '月付 · 概览测试', 'period', 1500, 'CNY', 1, 30, 100, '[]',
       '[{"channel":"web_checkout","methods":["alipay"]}]', '{}', 1, 'active', 'public', ?, ?)`,
  )
    .bind(PLAN_ID, stamp, stamp)
    .run();

  // 客户：今日 1 个、40 天前 1 个
  const today = await seedCustomer("today@test.com", new Date(now.getTime() - 60_000).toISOString());
  await seedCustomer("old@test.com", new Date(now.getTime() - 40 * 86_400_000).toISOString());

  // 订阅 5 条：生效(2 天后到期) / 生效(10 天后) / 已到期 / 流量耗尽 / 冻结(2 天后到期)
  const activeSoon = await seedCustomer("active-soon@test.com", stamp);
  const activeLater = await seedCustomer("active-later@test.com", stamp);
  const expired = await seedCustomer("expired@test.com", stamp);
  const exhausted = await seedCustomer("exhausted@test.com", stamp);
  const frozen = await seedCustomer("frozen@test.com", stamp);

  await seedSubscription({ customerId: activeSoon, expiresAt: expiresSoon });
  await seedSubscription({
    customerId: activeLater,
    expiresAt: new Date(now.getTime() + 10 * 86_400_000).toISOString(),
  });
  await seedSubscription({
    customerId: expired,
    expiresAt: new Date(now.getTime() - 86_400_000).toISOString(),
  });
  await seedSubscription({ customerId: exhausted, expiresAt: null, kind: "traffic", trafficRemaining: 0 });
  await seedSubscription({ customerId: frozen, expiresAt: frozenExpiresSoon, hold: "frozen" });

  // 订单：待支付 / 待发放 / 窗口内已支付 / 窗口外已支付 / mock / 退款单 / 未支付关闭
  await seedOrder({ code: "OV-PENDING", customerId: today, amountMinor: 1500, status: "pending", paidAt: null });
  await seedOrder({
    code: "OV-PROVISIONING",
    customerId: today,
    amountMinor: 1500,
    status: "provisioning",
    paidAt: new Date(now.getTime() - 120_000).toISOString(),
  });
  await seedOrder({
    code: "OV-PAID-TODAY",
    customerId: today,
    amountMinor: 1500,
    status: "active",
    paidAt: new Date(now.getTime() - 60_000).toISOString(),
  });
  await seedOrder({
    code: "OV-PAID-OLD",
    customerId: today,
    amountMinor: 9900,
    status: "active",
    paidAt: new Date(now.getTime() - 3 * 86_400_000).toISOString(),
  });
  await seedOrder({
    code: "OV-MOCK",
    customerId: today,
    amountMinor: 5000,
    status: "active",
    source: "mock",
    paidAt: new Date(now.getTime() - 30_000).toISOString(),
  });
  const refundedOrder = await seedOrder({
    code: "OV-REFUNDED",
    customerId: today,
    amountMinor: 2000,
    status: "refunded",
    paidAt: new Date(now.getTime() - 120_000).toISOString(),
  });
  await env.DB.prepare(
    `INSERT INTO refunds (order_id, amount_minor, mode, reason, operator, at, status)
     VALUES (?, 500, 'refund_only', '测试', 'ops@example.com', ?, 'done')`,
  )
    .bind(refundedOrder, new Date(now.getTime() - 60_000).toISOString())
    .run();
  await seedOrder({ code: "OV-CLOSED", customerId: today, amountMinor: 1000, status: "closed", paidAt: null });
});

describe("GET /api/admin/overview", () => {
  it("未登录 401", async () => {
    const anon = await call("/api/admin/overview", { auth: false });
    expect(anon.status).toBe(401);
  });

  it("窗口参数非法 → 400", async () => {
    expect((await overview("?since=abc")).status).toBe(400);
    expect(
      (
        await overview(
          `?since=${encodeURIComponent(until)}&until=${encodeURIComponent(since)}`,
        )
      ).status,
    ).toBe(400);
  });

  it("客户 / 订阅计数与状态口径", async () => {
    const res = await overview(
      `?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      window: { since: string; until: string };
      customers: { total: number; created_in_window: number };
      subscriptions: { total: number; active: number; expiring_7d: number };
    };

    // 7 个客户：today / old / 5 个订阅客户；其中 old（40 天前）落在窗口外
    expect(body.customers.total).toBe(7);
    expect(body.customers.created_in_window).toBe(6);
    expect(body.window.since).toBe(since);
    expect(body.window.until).toBe(until);

    // 5 条订阅：冻结 1 + 到期 1 + 耗尽 1 ⇒ active 2
    expect(body.subscriptions.total).toBe(5);
    expect(body.subscriptions.active).toBe(2);
    // 2 天内到期里有 2 条，其中冻结那条不算"即将到期"
    expect(body.subscriptions.expiring_7d).toBe(1);
  });

  it("收入扣退款、排除 mock、窗口外不计", async () => {
    const res = await overview(
      `?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`,
    );
    const body = (await res.json()) as {
      orders: {
        pending: number;
        provisioning: number;
        paid_in_window: number;
        revenue_minor: number;
        refunds_minor: number;
      };
    };
    expect(body.orders.pending).toBe(1);
    expect(body.orders.provisioning).toBe(1);
    // 窗口内：OV-PROVISIONING 1500 + OV-PAID-TODAY 1500 + OV-REFUNDED 2000
    // （mock 5000 不算；窗口外 9900 不算；closed/pending 没有 paid_at）
    expect(body.orders.paid_in_window).toBe(3);
    expect(body.orders.revenue_minor).toBe(5000);
    expect(body.orders.refunds_minor).toBe(500);
  });

  it("即将到期按到期升序，带套餐名，只列生效中的", async () => {
    const res = await overview(
      `?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`,
    );
    const body = (await res.json()) as {
      expiring: {
        customer_id: number;
        email: string;
        plan_name: string | null;
        expires_at: string;
      }[];
      recent_orders: { code: string }[];
    };
    expect(body.expiring).toHaveLength(1);
    expect(body.expiring[0]?.email).toBe("active-soon@test.com");
    expect(body.expiring[0]?.plan_name).toBe("月付 · 概览测试");
    expect(body.expiring[0]?.expires_at).toBe(expiresSoon);
    // 最近订单：按 id 倒序，最后插入的 OV-CLOSED 在最前
    expect(body.recent_orders[0]?.code).toBe("OV-CLOSED");
    expect(body.recent_orders).toHaveLength(7);
  });

  it("不传窗口也能用（服务端退回 UTC 当天，直到现在）", async () => {
    const res = await overview();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { window: { since: string; until: string } };
    expect(Date.parse(body.window.since)).toBeLessThanOrEqual(Date.parse(body.window.until));
    expect(body.window.since).toMatch(/T00:00:00\.000Z$/);
  });
});
