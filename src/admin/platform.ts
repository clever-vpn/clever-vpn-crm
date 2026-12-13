/**
 * 管理后台：cf-api 对接 `/api/admin/platform*`
 *
 * 五件事：
 *   `GET  /platform`             当前配置（**不含明文 token**）+ 最后成功/失败时间
 *   `PUT  /platform`             改基址 / 换 token（token 加密落库）
 *   `POST /platform/test`        真发一次只读请求，区分"没配好 / token 不对 / 网络不通"
 *   `POST /platform/provision`   重试卡在 `provisioning` 的订单（不再等每小时 cron）
 *   `GET  /platform/lines`       线路目录（只读直通 cf-api，供套餐/客户选线路）
 *
 * 为什么 `test` 要单独一个按钮：租户看到的报错一律是"支付成功但没开通"，
 * 真正原因却可能是三种完全不同的事。把判断做成一次点击，比让它猜强。
 */
import { PlatformError, listLines } from "../platform/client";
import { markPlatformError, markPlatformOk, readPlatformCreds, savePlatformCreds } from "../platform/creds";
import { platformAuth } from "../platform/client";
import { retryProvisioning } from "../platform/provision";

import type { Env } from "../env";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

const fail = (status: number, error: string, message?: string) =>
  json(message ? { error, message } : { error }, status);

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = (await request.json()) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * 一次只读探针：`GET /api/v1/account/status`。
 *
 * 它同时回答三件事：token 认不认、租户 id 是谁、真实余额多少。用最小的
 * 只读请求完成，不查客户列表，也不依赖 tenant id 参数。
 */
async function probe(env: Env): Promise<{
  ok: boolean;
  status?: number;
  message?: string;
  tenant?: string;
  real_balance?: number;
  currency?: string;
}> {
  try {
    const { base, token } = await platformAuth(env);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(`${base}/api/v1/account/status`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        signal: controller.signal,
      });
      if (res.ok) {
        let body: { tenant?: unknown; real_balance?: unknown; currency?: unknown } = {};
        try {
          body = (await res.json()) as typeof body;
        } catch {
          /* 200 但不是 JSON：下面统一报错 */
        }
        const tenant = String(body.tenant ?? "").trim();
        const realBalance = Number(body.real_balance);
        if (!/^\d+$/.test(tenant) || !Number.isFinite(realBalance)) {
          return {
            ok: false,
            status: res.status,
            message: "账户状态响应缺少 tenant / real_balance（cf-api 契约版本不匹配？）",
          };
        }
        return {
          ok: true,
          status: res.status,
          tenant,
          real_balance: realBalance,
          currency: String(body.currency ?? "").trim(),
        };
      }
      const text = await res.text();
      let message = text;
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        /* 网关错误页不是 JSON */
      }
      return { ok: false, status: res.status, message: (message || `HTTP ${res.status}`).slice(0, 300) };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    if (e instanceof PlatformError) {
      return { ok: false, status: e.status || undefined, message: e.message };
    }
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

export async function handleAdminPlatform(
  request: Request,
  env: Env,
  actor: string,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/admin".length);
  const method = request.method;

  if (method === "GET" && path === "/platform") {
    return json(await readPlatformCreds(env));
  }

  if (method === "PUT" && path === "/platform") {
    const body = await readBody(request);
    const result = await savePlatformCreds(env, {
      base_url: body.base_url,
      // 不传 = 不改；传 null = 清空
      token: "token" in body ? body.token : undefined,
    });
    if (!result.ok) return fail(400, result.code ?? "invalid", result.message);
    void actor;
    return json({ ok: true, ...result.view });
  }

  if (method === "POST" && path === "/platform/test") {
    const result = await probe(env);
    if (result.ok) {
      await markPlatformOk(env, result.tenant ?? "");
      return json({
        ok: true,
        status: result.status ?? 200,
        tenant: result.tenant,
        real_balance: result.real_balance,
        currency: result.currency,
      });
    }
    const message = result.message ?? "未知错误";
    await markPlatformError(env, message);
    // 401/403 是 token 问题，其余按网络/平台问题报；前端据此给不同建议
    const status = result.status === 401 || result.status === 403 ? 400 : 502;
    return json({ ok: false, status: result.status ?? 0, message }, status);
  }

  if (method === "POST" && path === "/platform/provision") {
    const result = await retryProvisioning(env, { limit: 50 });
    return json({ ok: true, ...result });
  }

  /**
   * 线路目录（只读直通 cf-api，不在本地落库）。
   *
   * 面板读不到时**不该**变成"套餐保存不了"：套餐设计器允许在没有目录时继续编辑原有选择，
   * 所以这里只回 502 + 一句能行动的说明。
   */
  if (method === "GET" && path === "/platform/lines") {
    try {
      const lines = await listLines(env);
      return json({ ok: true, lines });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof PlatformError && (e.status === 401 || e.status === 403)) {
        return fail(400, "invalid_token", `cf-api 拒绝了这把 token：${message}（去「设置 → cf-api 对接」换一把）`);
      }
      return fail(502, "platform_unavailable", `读不到 cf-api 线路目录：${message}`);
    }
  }

  return null;
}
