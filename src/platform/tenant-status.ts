/**
 * 租户状态：**AI 之前**问 cf-api「这个账户正不正常、真实余额是多少」。
 *
 * 契约：`clever-vpn-docs/docs/contracts/services/cf-api/tenant-status.md`（**租户面**那一条：
 * `GET /api/vN/account/status`，`jwtOrApi` —— 用本租户 D1 里那把 `cv_api_…`）。
 *
 * ## 为什么不能只在入口问
 *
 * 入口的 `verify-tenant` 只回答**身份**，而 studio 会话活 14 天；冻结、注销、欠费停用
 * 常常发生在会话中途。AI 是先花钱的动作，所以每次**真正要调模型**之前现读一次。
 *
 * ## 为什么 CRM 走租户面，而不是服务间
 *
 * 服务间接口要 `SERVICE_TOKEN`，而契约 §7 明令禁止把它放进租户可改的代码 ——
 * 自部署的 CRM 正属此类。CRM 只持有自己的租户 token，所以走租户面。
 *
 * ## 统一判据（自托管 / 托管一样）
 *
 * `status === "active"` **且** `real_balance > 0` 才放行。自托管 CRM 的 AI 虽然走租户
 * 自己的 Cloudflare 账号/网关，不消耗平台余额，但“平台欠费/冻结 ⇒ 产品不可用”是访问规则
 * （ADR 0018）。读不到/缺字段一律 fail closed。
 */

import { platformCreds } from "./creds";

import type { Env } from "../env";

/** 一次状态查询最多等多久；超时按"无法确认"处理（fail closed）。 */
export const TENANT_STATUS_TIMEOUT_MS = 5000;

export type TenantStatusVerdict =
  | { status: "active"; tenant: string; realBalance: number }
  | {
      status: "inactive";
      reason: "frozen" | "expired" | null;
      tenant: string;
      realBalance: number;
    }
  | { status: "deleted"; tenant: string; realBalance: number }
  /** 凭据被拒（已注销租户的 token 也会在网关被挡）—— 与"平台不可达"分开说 */
  | { status: "unavailable" }
  /** 没配对接 / 超时 / 5xx / 响应看不懂 —— 一律当"这次不能用" */
  | { status: "unreachable" };

export interface AiGateBlock {
  http: number;
  code: string;
  message: string;
}

/** 调 cf-api 租户面；**永不抛错**。 */
export async function checkTenantStatus(
  base: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TenantStatusVerdict> {
  const root = String(base ?? "").trim().replace(/\/+$/, "");
  const bearer = String(token ?? "").trim();
  if (!root || !bearer) return { status: "unreachable" };

  let response: Response;
  try {
    response = await fetchImpl(`${root}/api/v1/account/status`, {
      headers: { authorization: `Bearer ${bearer}`, accept: "application/json" },
      signal: AbortSignal.timeout(TENANT_STATUS_TIMEOUT_MS),
    });
  } catch {
    return { status: "unreachable" };
  }

  if (response.status === 401) return { status: "unavailable" };
  if (response.status !== 200) return { status: "unreachable" };

  let body: {
    tenant?: unknown;
    status?: unknown;
    inactive_reason?: unknown;
    real_balance?: unknown;
  };
  try {
    body = (await response.json()) as typeof body;
  } catch {
    return { status: "unreachable" };
  }

  // 身份和余额都是契约字段；缺一个都不能当成“账户正常”
  const tenant = String(body?.tenant ?? "").trim();
  if (!/^\d+$/.test(tenant)) return { status: "unreachable" };
  const realBalance = Number(body?.real_balance);
  if (!Number.isFinite(realBalance)) return { status: "unreachable" };

  const status = String(body?.status ?? "");
  if (status === "active") return { status: "active", tenant, realBalance };
  if (status === "deleted") return { status: "deleted", tenant, realBalance };
  if (status === "inactive") {
    const reason = body?.inactive_reason;
    return {
      status: "inactive",
      reason: reason === "frozen" || reason === "expired" ? reason : null,
      tenant,
      realBalance,
    };
  }
  return { status: "unreachable" };
}

/**
 * 读本租户的状态。凭据来自 D1（加密存的那把），**不来自 env / secret**：
 * 托管分片一个 Worker 服务多个租户，部署级 secret 在模型上就是错的。
 */
export async function tenantStatusFor(
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<TenantStatusVerdict> {
  const creds = await platformCreds(env);
  if (!creds.token) return { status: "unreachable" };
  return checkTenantStatus(creds.base, creds.token, fetchImpl);
}

/**
 * 结论 → 拒绝报文（放行返回 `null`）。
 *
 * 文案只写在这里：两个 AI 入口（`ai-draft` / AI 选页）共用同一套人话，
 * 避免一处说"冻结"、另一处说"系统错误"。
 */
export function aiGateBlock(verdict: TenantStatusVerdict): AiGateBlock | null {
  switch (verdict.status) {
    case "active":
      if (verdict.realBalance > 0) return null;
      return {
        http: 403,
        code: "ai_insufficient_balance",
        message: "账户余额不足（真实余额 ≤ 0），AI 配置助手已暂停。充值后再试。",
      };
    case "inactive":
      return {
        http: 403,
        code: "ai_account_blocked",
        message:
          verdict.reason === "frozen"
            ? "账户已冻结，AI 配置助手已暂停。请在面板处理账户后再试。"
            : "账户已停用（欠费或到期），AI 配置助手已暂停。充值/续期后再试。",
      };
    case "deleted":
      return {
        http: 403,
        code: "ai_account_blocked",
        message: "账户已注销，AI 配置助手不可用。",
      };
    case "unavailable":
      return {
        http: 403,
        code: "ai_account_blocked",
        message: "账户不可用（已注销或凭据失效），AI 配置助手已暂停。请回面板重新配置 cf-api 对接。",
      };
    case "unreachable":
      return {
        http: 503,
        code: "ai_gate_unreachable",
        message:
          "暂时无法确认账户状态（cf-api 未配置或不可达），AI 配置助手已暂停。请先在设置中配置 cf-api 对接，稍后再试。",
      };
  }
}
