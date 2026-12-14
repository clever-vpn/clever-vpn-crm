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
import { readPointer } from "../site/publish";
import { listReleases, rollbackV2 } from "../site/v2";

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
    const pointer = await readPointer(env, tenantId);
    const releases = await listReleases(env, tenantId);
    return json({
      active: pointer?.releaseSeq ?? null,
      live: pointer ? { outputSha: pointer.outputSha, renderedAt: pointer.renderedAt } : null,
      templateFrom: pointer ? `release:v${pointer.releaseSeq}` : "",
      releases: releases.map((r) => ({
        seq: r.seq,
        source_sha: r.source_sha,
        template_sha: r.source_sha,
        settings_sha: r.settings_sha,
        output_sha: r.output_sha,
        template_standard: r.template_standard,
        sdk_version: r.sdk_version,
        crm_api_version: r.crm_api_version,
        files: r.files,
        bytes: r.bytes,
        created_at: r.created_at,
      })),
    });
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
    const result = await rollbackV2(env, tenantId, n, actor);
    if (!result) return fail(404, "release_not_found", `没有第 ${n} 版`);
    return json({
      ok: true,
      active: result.seq,
      live: result.output_sha,
      renderedAt: new Date().toISOString(),
    });
  }

  return null;
}
