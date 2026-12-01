/**
 * 关闭 2FA 必须同时验证密码 + 当前 TOTP。
 *
 * 只验密码时，拿到密码的人可以在已登录会话里把第二因素关掉；这条用
 * 「密码正确但没给验证码」和「密码+正确验证码」两种请求钉住。
 */
import { exports as rawExports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import { env } from "./apply-migrations";
import { totpCode } from "../../src/admin/crypto";

const BASE = "https://crm.test";
const CSRF = { "x-crm-request": "1" };
const EMAIL = "ops@example.com";
const PASSWORD = "crm-admin-2026";
const DEV_PASSWORD_HASH =
  "pbkdf2$sha256$50000$Y2xldmVydnBuLWRldi1zYQ$pNN_GLa4DQySXqMVpf9UB8ETxhsV6Z64uKaqiB190Mo";
const SECRET = "JBSWY3DPEHPK3PXP";

const worker = rawExports as unknown as {
  default: { fetch(request: Request): Promise<Response> };
};

let adminCookie = "";

function fetchJson(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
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

beforeAll(async () => {
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO admin_users (email, password_hash, totp_secret, totp_enabled, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?)`,
  )
    .bind(EMAIL, DEV_PASSWORD_HASH, SECRET, now, now)
    .run();

  const login = await fetchJson("/api/admin/login", {
    method: "POST",
    headers: { ...CSRF },
    body: { email: EMAIL, password: PASSWORD },
  });
  expect(login.status).toBe(200);
  const pending = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(pending).toContain("crm_admin_pending=");
  const body = (await login.json()) as { totp_required?: boolean };
  expect(body.totp_required).toBe(true);

  const code = await totpCode(SECRET);
  const totp = await fetchJson("/api/admin/login/totp", {
    method: "POST",
    headers: { ...CSRF, cookie: pending },
    body: { code },
  });
  expect(totp.status).toBe(200);
  adminCookie = (totp.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(adminCookie).toContain("crm_admin=");
});

describe("关闭两步验证", () => {
  it("只给密码、不给验证码：拒绝，2FA 仍开启", async () => {
    const res = await adminCall("/api/admin/2fa/disable", {
      method: "POST",
      body: { password: PASSWORD },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_code");

    const me = (await (await adminCall("/api/admin/me")).json()) as {
      totp_enabled: boolean;
    };
    expect(me.totp_enabled).toBe(true);
  });

  it("密码 + 当前 TOTP：允许关闭，之后密码登录不再要求 TOTP", async () => {
    const code = await totpCode(SECRET);
    const res = await adminCall("/api/admin/2fa/disable", {
      method: "POST",
      body: { password: PASSWORD, code },
    });
    expect(res.status).toBe(200);

    const me = (await (await adminCall("/api/admin/me")).json()) as {
      totp_enabled: boolean;
    };
    expect(me.totp_enabled).toBe(false);

    const login = await fetchJson("/api/admin/login", {
      method: "POST",
      headers: { ...CSRF },
      body: { email: EMAIL, password: PASSWORD },
    });
    expect(login.status).toBe(200);
    expect(((await login.json()) as { ok?: boolean }).ok).toBe(true);
  });
});
