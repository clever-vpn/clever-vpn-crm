/**
 * 管理后台：站点 `/api/admin/site*`
 *
 * 三件事，各自独立：
 *   `GET  /site`          当前线上版本 + 最近版本 + 模板是否就绪（后台首屏就靠它）
 *   `POST /site/publish`  发布一版（模板实例化 → 写 R2 → 切指针）
 *   `POST /site/rollback` 把指针指回某个已有的 n（不重建、不经过 studio、不计费）
 *
 * **不在这里做的事**：自定义域名（见 `admin/domains.ts`）、站点编辑（site-studio）、
 * 模板上传（构建期由 `npm run site:template:upload` 做）。
 */
import { latestRelease, publishSite, rerenderSite, rollbackSite, siteState } from "../site/publish";
import { buildScope, readSiteSettings, saveSiteSettings } from "../site/settings";

import type { Env } from "../env";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

const fail = (status: number, error: string, message?: string) =>
  json(message ? { error, message } : { error }, status);

/**
 * 站点调 CRM 的地址：`SITE_API_BASE` 配了就用它，否则就是这次请求的 origin。
 *
 * 它会被写进 `/_crm/config.js`（输出的一部分），所以必须是**租户站点能访问到**的
 * 地址，不能拿 studio 的 origin 冒充。
 */
function apiBaseOf(env: Env, request: Request): string {
  return (env.SITE_API_BASE ?? "").trim() || new URL(request.url).origin;
}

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

  // ── 品牌设置：发布时渲染进输出，改完要重新发布才生效 ──
  if (method === "GET" && path === "/site/settings") {
    const settings = await readSiteSettings(env);
    // `scope` = 现在**真正生效**的值（颜色留空时它是跟随主题的那一套）。表单用它
    // 回填"没存过但看得见"的项，见 `web/src/site-fields.ts` 的 effectiveInitialValues。
    return json({ settings, scope: buildScope(settings, "我的站点") });
  }

  if (method === "PUT" && path === "/site/settings") {
    const body = (await readBody(request)) as {
      if_rev?: unknown;
      values?: unknown;
      /** `{ downloads: [...] }`；**不传就不动**（老客户端只改设置时别清空集合） */
      collections?: unknown;
    };
    const result = await saveSiteSettings(env, {
      ifRev: typeof body.if_rev === "number" ? body.if_rev : undefined,
      values: body.values,
      collections: body.collections,
    });
    if (result.ok) {
      /**
       * **保存设置 = 自动重渲染**（契约 §0.1 / D3）：发布版本不变，只换线上输出。
       * 失败也要如实回："设置存了，但线上没换" —— 悄悄成功比失败更糟。
       */
      const rendered = await rerenderSite(env, tenantId, {
        apiBase: apiBaseOf(env, request),
      });
      return json({
        ok: true,
        ...result.settings,
        // 从没发布过 ⇒ 没有线上设计可烘：不报错，也没有 live
        live:
          rendered.ok && rendered.rendered
            ? { outputSha: rendered.outputSha, renderedAt: rendered.renderedAt, settingsRev: rendered.settingsRev }
            : null,
        ...(rendered.ok
          ? { unused_settings: rendered.unusedSettings }
          : { render_error: { code: rendered.code, message: rendered.message, issues: rendered.issues ?? [] } }),
      });
    }
    // 乐观锁冲突是 409，其余是 400：前端据此决定"提示重试"还是"指出哪个字段"
    return json(
      { error: result.code, message: result.message },
      result.code === "rev_conflict" ? 409 : 400,
    );
  }

  if (method === "POST" && path === "/site/publish") {
    const body = await readBody(request);
    /**
     * **默认发"最近一次发布的那份模板"**（租户在 studio 里发过就用它，从没发过就用
     * 部署自带的默认模板）。
     *
     * 这条默认值的意义：后台只改了设置（套餐价格、下载入口）时，点一次「发布」就该
     * 用租户自己的页面重渲染，而不是退回默认模板把租户的改动抹掉。
     */
    const latest = await latestRelease(env, tenantId);
    const result = await publishSite(env, tenantId, {
      // 站点调 CRM 的地址：默认就是管理后台自己的 origin
      apiBase: (env.SITE_API_BASE ?? "").trim() || new URL(request.url).origin,
      templateSha: latest?.templateSha,
      trigger: "crm",
      actor,
    });
    if (!result.ok) {
      // L0 失败是"内容有问题"，不是服务器错误：400 + 逐条 issues。
      // 其余（`no_template` / `version_conflict` …）是 409：状态不允许，不是格式错。
      const status = result.code === "l0_failed" ? 400 : 409;
      return json(
        { error: result.code, message: result.message, ...(result.issues ? { issues: result.issues } : {}) },
        status,
      );
    }
    return json(result);
  }

  if (method === "POST" && path === "/site/rollback") {
    const body = await readBody(request);
    const n = Number(body.version ?? 0) || 0;
    if (n <= 0) return fail(400, "bad_version", "需要 version（正整数）");
    if (!env.HOSTS) return fail(500, "kv_not_configured", "没有绑定 HOSTS（KV）");

    /**
     * 回滚 = **模板回滚、设置不回滚**：把 `release_seq` 指回第 n 次发布，然后用
     * **当前设置**重新渲染一次 —— 所以线上品牌名/配色仍是现在这套，只有页面
     * 结构退回旧版。**不产生新版本**（`site_releases` 不增行），只写指针审计。
     */
    const result = await rollbackSite(env, tenantId, n, {
      apiBase: apiBaseOf(env, request),
      actor,
    });
    if (!result.ok) {
      const status = result.code === "unknown_version" ? 404 : 422;
      return json({ error: result.code, message: result.message, ...(result.issues ? { issues: result.issues } : {}) }, status);
    }
    return json({ ok: true, active: n, live: result.outputSha, renderedAt: result.renderedAt });
  }

  return null;
}
