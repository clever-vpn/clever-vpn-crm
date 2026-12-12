/**
 * 管理后台：站点 `/api/admin/site*`
 *
 * 两件事：
 *   `GET  /site`          当前线上版本 + 最近版本（后台首屏、回滚都靠它）
 *   `POST /site/rollback` 把指针指回某个已有的 n（不重建、不重渲染、不经过 studio）
 *
 * 站点编辑与发布都在 site-studio：后台不再有设置页，也不再有「发布站点」——
 * 设置随草稿走，发布才产生版本（契约 `site-studio.md` §1 / §5）。
 *
 * **不在这里做的事**：自定义域名（见 `admin/domains.ts`）、站点编辑（site-studio）。
 */
import { rollbackSite, siteState } from "../site/publish";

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
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function handleAdminSite(
  request: Request,
  env: Env,
  tenantId: string,
  actor: string,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/admin".length);
  const method = request.method;

  if (method === "GET" && path === "/site") {
    return json(await siteState(env, tenantId));
  }

  if (method === "POST" && path === "/site/rollback") {
    const body = await readBody(request);
    const n = Number(body.version ?? 0) || 0;
    if (n <= 0) return fail(400, "bad_version", "需要 version（正整数）");
    if (!env.HOSTS) return fail(500, "kv_not_configured", "没有绑定 HOSTS（KV）");

    /**
     * 回滚 = 把指针切回某一版的输出。发布记录是不可变快照（模板 + 设置 + 输出），
     * 所以**不重渲染**：线上字节逐字节等于那一版。不产生新版本，只写指针审计。
     */
    const result = await rollbackSite(env, tenantId, n, { actor });
    if (!result.ok) {
      const status =
        result.code === "unknown_version" ? 404 : result.code === "output_missing" ? 410 : 422;
      return json(
        { error: result.code, message: result.message, ...(result.issues ? { issues: result.issues } : {}) },
        status,
      );
    }
    return json({
      ok: true,
      active: n,
      live: result.outputSha,
      renderedAt: result.renderedAt,
    });
  }

  return null;
}
