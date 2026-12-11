/**
 * 租户状态客户端（`clever-vpn-docs/docs/contracts/services/cf-api/tenant-status.md`）。
 *
 * 纯逻辑，Node 里就能测：打哪个 URL、怎么映射事实、读不到时怎么 fail closed、
 * 以及每种结论给什么样的人话（文案只有一处，两个 AI 入口共用）。
 */
import { describe, expect, it } from "vitest";

import {
  aiGateBlock,
  checkTenantStatus,
  TENANT_STATUS_TIMEOUT_MS,
} from "../src/platform/tenant-status";

const TOKEN = "cv_api_test";
const BASE = "https://api.cf.test";

function fakeFetch(
  body: unknown,
  status = 200,
): { impl: typeof fetch; calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("租户状态：事实映射", () => {
  it.each([
    [{ status: "active", inactive_reason: null }, { status: "active" }],
    [{ status: "inactive", inactive_reason: "frozen" }, { status: "inactive", reason: "frozen" }],
    [{ status: "inactive", inactive_reason: "expired" }, { status: "inactive", reason: "expired" }],
    [{ status: "inactive", inactive_reason: "other" }, { status: "inactive", reason: null }],
    [{ status: "deleted", inactive_reason: null }, { status: "deleted" }],
    [{ status: "something-new" }, { status: "unreachable" }],
  ])("cf-api 说 %j ⇒ %j", async (body, expected) => {
    const f = fakeFetch(body);
    expect(await checkTenantStatus(BASE, TOKEN, f.impl)).toEqual(expected);
  });
});

describe("租户状态：请求形状", () => {
  it("打租户面那条，带租户 token，基址去尾斜杠", async () => {
    const f = fakeFetch({ status: "active" });
    await checkTenantStatus(`${BASE}///`, TOKEN, f.impl);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe(`${BASE}/api/v1/account/status`);
    const headers = f.calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("没配基址 / 没 token ⇒ 不发请求", async () => {
    const f = fakeFetch({ status: "active" });
    expect(await checkTenantStatus("", TOKEN, f.impl)).toEqual({ status: "unreachable" });
    expect(await checkTenantStatus(BASE, "", f.impl)).toEqual({ status: "unreachable" });
    expect(f.calls).toEqual([]);
  });
});

describe("租户状态：fail closed", () => {
  it("401 ⇒ unavailable（凭据被拒：已注销租户的 token 也会这样）", async () => {
    const f = fakeFetch({ error: "invalid api token" }, 401);
    expect(await checkTenantStatus(BASE, TOKEN, f.impl)).toEqual({ status: "unavailable" });
  });

  it.each([400, 404, 500, 503])("HTTP %i ⇒ unreachable", async (code) => {
    const f = fakeFetch({ error: "x" }, code);
    expect(await checkTenantStatus(BASE, TOKEN, f.impl)).toEqual({ status: "unreachable" });
  });

  it("响应不是 JSON ⇒ unreachable", async () => {
    const f = fakeFetch("<html>oops</html>");
    expect(await checkTenantStatus(BASE, TOKEN, f.impl)).toEqual({ status: "unreachable" });
  });

  it("网络异常 ⇒ unreachable，不抛错", async () => {
    const boom = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    expect(await checkTenantStatus(BASE, TOKEN, boom)).toEqual({ status: "unreachable" });
  });

  it("超时上限 5s（fail closed 不能把管理员挂住）", () => {
    expect(TENANT_STATUS_TIMEOUT_MS).toBe(5000);
  });
});

describe("结论 → 拒绝报文", () => {
  it("active 放行", () => {
    expect(aiGateBlock({ status: "active" })).toBeNull();
  });

  it("冻结 / 停用 / 注销 ⇒ 403 ai_account_blocked，文案能直接行动", () => {
    const frozen = aiGateBlock({ status: "inactive", reason: "frozen" })!;
    expect(frozen).toMatchObject({ http: 403, code: "ai_account_blocked" });
    expect(frozen.message).toContain("冻结");

    const expired = aiGateBlock({ status: "inactive", reason: "expired" })!;
    expect(expired.http).toBe(403);
    expect(expired.message).toContain("停用");

    const deleted = aiGateBlock({ status: "deleted" })!;
    expect(deleted.http).toBe(403);
    expect(deleted.message).toContain("注销");
  });

  it("读不到 ⇒ 503 ai_gate_unreachable（说'无法确认'，不说'账户异常'）", () => {
    for (const verdict of [{ status: "unreachable" as const }, { status: "unavailable" as const }]) {
      const block = aiGateBlock(verdict)!;
      if (verdict.status === "unreachable") {
        expect(block).toMatchObject({ http: 503, code: "ai_gate_unreachable" });
        expect(block.message).toContain("暂时无法确认");
      } else {
        expect(block).toMatchObject({ http: 403, code: "ai_account_blocked" });
      }
    }
  });
});
