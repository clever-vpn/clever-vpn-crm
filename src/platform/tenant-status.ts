/**
 * 租户状态：**花钱之前**问 cf-api「这个账户现在正不正常」。
 *
 * 契约：`clever-vpn-docs/docs/contracts/services/cf-api/tenant-status.md`（**租户面**那一条：
 * `GET /api/vN/account/status`，`jwtOrApi` —— 用本租户 D1 里那把 `cv_api_…`）。
 *
 * ## 为什么不能只在入口问
 *
 * 入口的 `verify-tenant` 只回答**身份**，而 studio 会话活 14 天；冻结、注销、欠费停用
 * 常常发生在会话中途。AI 是我们先垫钱的成本（网关日志按 `metadata.tenant` 记账），
 * 所以每次**真正要调模型**之前现读一次账户状态。
 *
 * ## 为什么 CRM 走租户面，而不是服务间
 *
 * 服务间接口要 `SERVICE_TOKEN`，而契约 §7 明令禁止把它放进租户可改的代码 ——
 * 自部署的 CRM 正属此类。CRM 只持有自己的租户 token，所以走租户面。
 *
 * ## 三条纪律（契约 §4）
 *
 * 1. **只在要花钱的动作前调用**：AI 配置助手（`ai-draft`）、AI 选页（`ai-fetch-doc` 的可选一步）。
 * 2. **fail closed**：读不到就是"这次不能用"，但文案要区分"账户异常"与"暂时无法确认"。
 * 3. **只挡 AI**：AI 选页被挡时仍按关键词抓文档（该端点本来就能无 AI 工作）。
 *
 * 不缓存：该端点自带每小时限流（`AI_LIMITS.perHour`），调用量本来就极低；不缓存 = 解冻立刻恢复。
 */

import { platformCreds } from "./creds";

import type { Env } from "../env";

/** 一次状态查询最多等多久；超时按"无法确认"处理（fail closed）。 */
export const TENANT_STATUS_TIMEOUT_MS = 5000;

export type TenantStatusVerdict =
  | { status: "active" }
  | { status: "inactive"; reason: "frozen" | "expired" | null }
  | { status: "deleted" }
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

  let body: { status?: unknown; inactive_reason?: unknown };
  try {
    body = (await response.json()) as typeof body;
  } catch {
    return { status: "unreachable" };
  }

  const status = String(body?.status ?? "");
  if (status === "active") return { status: "active" };
  if (status === "deleted") return { status: "deleted" };
  if (status === "inactive") {
    const reason = body?.inactive_reason;
    return {
      status: "inactive",
      reason: reason === "frozen" || reason === "expired" ? reason : null,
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
 * 结论 → 拒绝报文（`active` 返回 `null` = 放行）。
 *
 * 文案只写在这里：两个 AI 入口（`ai-draft` / AI 选页）共用同一套人话，
 * 避免一处说"冻结"、另一处说"系统错误"。
 */
export function aiGateBlock(verdict: TenantStatusVerdict): AiGateBlock | null {
  switch (verdict.status) {
    case "active":
      return null;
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
        message: "暂时无法确认账户状态，AI 配置助手已暂停。稍后再试。",
      };
  }
}
