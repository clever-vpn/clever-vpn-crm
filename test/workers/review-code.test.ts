/**
 * 集成测试：管理员给单个客户开的审核登录码
 *
 * 审核码是邮箱验证码之外的备用入口：管理员填 6 位数字即启用，清空即停止。
 * 只验证行为，不验证 UI。
 */
import { exports as rawExports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import { env } from "./apply-migrations";

const BASE = "https://crm.test";
const CSRF = { "x-crm-request": "1" };
const DEV_PASSWORD_HASH =
  "pbkdf2$sha256$50000$Y2xldmVydnBuLWRldi1zYQ$pNN_GLa4DQySXqMVpf9UB8ETxhsV6Z64uKaqiB190Mo";

const worker = rawExports as unknown as {
  default: { fetch(request: Request): Promise<Response> };
};

let cookie = "";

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

async function createCustomer(email: string): Promise<number> {
  const res = await call("/api/admin/customers", { method: "POST", body: { email } });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { customer: { id: number } };
  return body.customer.id;
}

async function setReviewCode(customerId: number, code: string | null): Promise<Response> {
  return call(`/api/admin/customers/${customerId}/review-code`, {
    method: "POST",
    body: { review_code: code },
  });
}

function verify(email: string, code: string) {
  return worker.default.fetch(
    new Request(`${BASE}/api/app/v1/auth/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code }),
    }),
  );
}

async function sendCode(email: string): Promise<string> {
  const res = await worker.default.fetch(
    new Request(`${BASE}/api/app/v1/auth/send-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { code?: string };
  expect(body.code, "非 production 应回显验证码").toBeTruthy();
  return body.code as string;
}

beforeAll(async () => {
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO admin_users (email, password_hash, totp_enabled, created_at, updated_at)
     VALUES (?, ?, 0, ?, ?)`,
  )
    .bind("ops@example.com", DEV_PASSWORD_HASH, now, now)
    .run();

  const res = await call("/api/admin/login", {
    method: "POST",
    auth: false,
    body: { email: "ops@example.com", password: "crm-admin-2026" },
  });
  expect(res.status).toBe(200);
  cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(cookie).toContain("crm_admin=");
});

describe("客户审核登录码", () => {
  it("启用后审核码能登录，并且可以重复使用", async () => {
    const email = "review-a@test.com";
    const id = await createCustomer(email);
    expect((await setReviewCode(id, "482913")).status).toBe(200);

    const first = await verify(email, "482913");
    expect(first.status).toBe(200);
    const body = (await first.json()) as { session_token?: string; user: { email: string } };
    expect(body.session_token).toBeTruthy();
    expect(body.user.email).toBe(email);

    const second = await verify(email, "482913");
    expect(second.status).toBe(200);
  });

  it("启用审核码后邮箱验证码仍然可用", async () => {
    const email = "review-b@test.com";
    const id = await createCustomer(email);
    expect((await setReviewCode(id, "771204")).status).toBe(200);

    const code = await sendCode(email);
    const res = await verify(email, code);
    expect(res.status).toBe(200);
  });

  it("清空审核码后只能用邮箱验证码", async () => {
    const email = "review-c@test.com";
    const id = await createCustomer(email);
    expect((await setReviewCode(id, "550318")).status).toBe(200);
    expect((await verify(email, "550318")).status).toBe(200);

    expect((await setReviewCode(id, null)).status).toBe(200);
    expect((await verify(email, "550318")).status).toBe(400);

    const code = await sendCode(email);
    expect((await verify(email, code)).status).toBe(200);
  });

  it("审核码不会给不存在的客户建号", async () => {
    const res = await verify("review-missing@test.com", "123456");
    expect(res.status).toBe(400);
    const row = await env.DB.prepare(`SELECT id FROM customers WHERE email = ?`)
      .bind("review-missing@test.com")
      .first();
    expect(row).toBeNull();
  });

  it("后台校验 6 位数字，并在客户列表里返回当前审核码", async () => {
    const email = "review-d@test.com";
    const id = await createCustomer(email);

    expect((await setReviewCode(id, "12345")).status).toBe(400);
    expect((await setReviewCode(id, "abc123")).status).toBe(400);
    expect((await setReviewCode(id, "090807")).status).toBe(200);

    const list = await call("/api/admin/customers");
    const { customers } = (await list.json()) as {
      customers: { email: string; review_code: string | null }[];
    };
    expect(customers.find((c) => c.email === email)?.review_code).toBe("090807");
  });

  it("未登录不能改审核码", async () => {
    const email = "review-e@test.com";
    const id = await createCustomer(email);
    const res = await call(`/api/admin/customers/${id}/review-code`, {
      method: "POST",
      auth: false,
      body: { review_code: "123456" },
    });
    expect(res.status).toBe(401);
  });

  it("审核码管理页：review=1 只返回已启用，q 可查任意客户", async () => {
    const enabledEmail = "lookup-enabled@test.com";
    const plainEmail = "lookup-plain@test.com";
    const enabledId = await createCustomer(enabledEmail);
    await createCustomer(plainEmail);
    expect((await setReviewCode(enabledId, "246810")).status).toBe(200);

    const enabledList = await call("/api/admin/customers?review=1");
    expect(enabledList.status).toBe(200);
    const enabled = (await enabledList.json()) as {
      customers: { email: string; review_code: string | null }[];
    };
    expect(enabled.customers.some((c) => c.email === enabledEmail)).toBe(true);
    expect(enabled.customers.some((c) => c.email === plainEmail)).toBe(false);
    expect(enabled.customers.every((c) => c.review_code !== null)).toBe(true);

    // 搜索不区分大小写；没有审核码的客户也要能搜到，才能给他启用
    const searched = await call("/api/admin/customers?q=LOOKUP-");
    expect(searched.status).toBe(200);
    const found = (await searched.json()) as { customers: { email: string }[] };
    expect(found.customers.map((c) => c.email).sort()).toEqual(
      [enabledEmail, plainEmail].sort(),
    );

    // 两个条件同时给：只在已启用里按邮箱筛
    const both = await call("/api/admin/customers?review=1&q=lookup-");
    const mixed = (await both.json()) as { customers: { email: string }[] };
    expect(mixed.customers.map((c) => c.email)).toEqual([enabledEmail]);
  });

  it("审核码管理页：客户超过 200 个时仍能查到旧的审核账号", async () => {
    const oldEmail = "review-old@test.com";
    const oldId = await createCustomer(oldEmail);
    expect((await setReviewCode(oldId, "135790")).status).toBe(200);

    const now = new Date().toISOString();
    await env.DB.prepare(
      `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 205)
       INSERT INTO customers (uuid, email, status, created_at)
       SELECT 'bulk-' || x, 'review-bulk-' || x || '@test.com', 'active', ? FROM n`,
    )
      .bind(now)
      .run();

    const defaultList = await call("/api/admin/customers");
    const defaultBody = (await defaultList.json()) as { customers: { email: string }[] };
    expect(defaultBody.customers.some((c) => c.email === oldEmail)).toBe(false);

    const reviewList = await call("/api/admin/customers?review=1");
    const reviewBody = (await reviewList.json()) as { customers: { email: string }[] };
    expect(reviewBody.customers.some((c) => c.email === oldEmail)).toBe(true);
  });
});
