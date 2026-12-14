/**
 * Clever VPN CRM — Worker 入口
 *
 * 只做两件事，同一个 Worker + 同一个 D1：
 *   /*               → 管理后台 SPA（assets）。CRM 是独立域名，**入口就是 `/`**，
 *                      不该让人记 `/admin`（`/admin/*` 只留 302 兼容书签）。
 *   /api/admin/*     → 管理后台 API（Cookie 会话）
 *   /api/app/v1/*    → 终端客户端（App / Site）共用的接口（Bearer）
 *
 * **官网不在这个 Worker 里**。静态站（首页 / 定价 / 我的 …）完全独立部署，
 * 可以是任何域名，通过 `Authorization: Bearer <session_token>` 调 `/api/app/v1/*`。
 * 样例见 `site-template/`。这样做的好处：官网和后台不同源，租户（或 AI）改官网
 * 的脚本伤不到后台；CRM 也不必关心第三方 Cookie 政策。
 */

import { ensureSchema } from "./db";
import { SchemaGateError, ensureTenantSchema } from "./db/schema-guard";
import { isSpaDeepLink, panelRoute } from "./panel-route";
import type { Env } from "./env";
import { handleAppApi } from "./app/router";
import { handleAdminApi, readAdminSession } from "./admin/router";
import { handlePayRoutes } from "./payments/routes";
import { verifySiteAccess } from "./site/access";
import { handleAppBind, handleAppContext } from "./app/binding";
import { buildStarter, listReleases, releaseOf, sourceOfRelease, packageAsset, publishV2, rollbackV2 } from "./site/v2";
import { checkTemplatePath, contentTypeOfPath } from "./site/template-store";
import { checkUploadId, stagingKey } from "./site/template-ingest";
import { handleStudioTicket } from "./site/studio-ticket";
import { retryProvisioning } from "./platform/provision";
import { runSettlement } from "./subscriptions/store";
import { handleUnsubscribe } from "./notices/unsubscribe";
import { sendPendingNotices } from "./notices/store";
import { pollPendingOrders } from "./payments/poll";
import { retryGoogleConsumes } from "./payments/iap-poll";
import { getNumberSetting, setSetting } from "./settings";
import { TenantResolveError, ensureConfig, modeOf, platformSlug, scopeToTenant } from "./tenant/scope";
import type { Scoped } from "./tenant/scope";

/** 每小时重活的门：距上次执行 ≥55 分钟就允许跑（漏了下一 tick 自动补，不用等整点） */
const HOURLY_EVERY_MS = 55 * 60 * 1000;
const LAST_HOURLY_RUN = "last_hourly_run";

async function dueForHourly(env: Env, now: Date): Promise<boolean> {
  const last = await getNumberSetting(env, LAST_HOURLY_RUN);
  // 首次部署没有这一行 ⇒ 立刻跑一次（否则要空等 55 分钟）
  if (last === null) return true;
  return now.getTime() - last >= HOURLY_EVERY_MS;
}

async function markHourlyRun(env: Env, now: Date): Promise<void> {
  await setSetting(env, LAST_HOURLY_RUN, String(now.getTime()), now);
}

export type { Env };

/** 管理后台是 SPA：构建输出落在 `admin/` 前缀下，**入口是 `/`** */
/**
 * 站点对外地址：优先 `SITE_URL`；多租户下用后台域里的 slug 拼 `{SITES_ROOT}`。
 *
 * 为什么用后台域而不是 site 域：这个响应是 studio 调 `/api/site/deliver` 时拿的，
 * 请求的 Host 是租户的后台域（`{slug}.<ADMIN_ZONE>`），slug 就在里面。
 */
function siteUrlOf(env: Env, request: Request): string | null {
  const explicit = (env.SITE_URL ?? "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  if (modeOf(env) !== "multi") return null;
  const slug = platformSlug(new URL(request.url).hostname.toLowerCase(), env.ADMIN_ZONE);
  const root = (env.SITES_ROOT ?? "").trim();
  if (!slug || !root) return null;
  return `https://${slug}.${root}`;
}

const ADMIN_INDEX = "/admin/index.html";


function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, rawEnv: Env): Promise<Response> {
    // 每个 isolate 首次请求做一次配置自检：绑定漏了要在这里喊，不要等到某个租户
    // 第一次请求才暴露成"离奇的 500"。结果同时挂在 /__version 上供部署后核对。
    const config = ensureConfig(rawEnv as unknown as Record<string, unknown>);

    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return json({ status: "ok" });
    }

    /**
     * 取库：single（默认）原样用 `env.DB`；multi 走 `host → KV → slot`。
     * 业务代码只看到 `env.DB`，不判别模式（见 src/tenant/scope.ts）。
     * 解析失败**绝不回落默认租户** —— 未知域名就是 404。
     */
    let scoped: Scoped;
    try {
      scoped = await scopeToTenant(request, rawEnv as never);
    } catch (error) {
      if (error instanceof TenantResolveError) {
        if (error.code === "suspended") {
          // 410 而不是 404：域名解析得到、只是这个租户被停用，说清楚好排障
          return new Response("站点已暂停", { status: 410 });
        }
        return json(
          { error: error.code, message: error.message },
          error.code === "unknown_host" ? 404 : 500,
        );
      }
      throw error;
    }
    const env = scoped.env as unknown as Env;

    if (url.pathname === "/__version") {
      return json({
        code: env.CRM_CODE_VERSION ?? "dev",
        mode: modeOf(rawEnv),
        tenant: scoped.tenantId || null,
        config: { ok: config.ok, problems: config.problems, dbs: config.dbs },
      });
    }

    /**
     * **多租户的 schema 门禁**：迁移在 CRM shard 里按需执行（`src/db/schema-guard.ts`）。
     *
     * 为什么在这里：分片里每个租户一个库，唯一知道"这个库该是什么 schema"的，就是
     * 正在服务它的这份代码。cf-api 只在**建库/重置**时执行租户 SQL（Phase 2 再搬），
     * 而"升级"跟着请求走：该租户第一次被访问时补齐，之后 5 分钟零 I/O。
     *
     * 为什么在 `/__version` **之后**：库比代码新的时候，`/__version` 正是排障要先看的
     * 端点（代码版本 / 契约版本 / 配置自检），不能连它一起挡掉。
     *
     * 为什么 single 跳过：自部署由 CI 在部署前 `wrangler d1 migrations apply --remote`
     * 完成，行为与之前完全一致。
     *
     * 失败一律 503：`schema_ahead`（库比代码新，等新代码）/ `schema_migration_failed`
     * （补迁移失败，批次已回滚、台账未记，下次请求重试）。两者都不是客户端能修的。
     */
    if (modeOf(rawEnv) === "multi") {
      try {
        await ensureTenantSchema(scoped.env.DB, scoped.slot, scoped.d1Uuid);
      } catch (error) {
        const code = error instanceof SchemaGateError ? error.code : "schema_migration_failed";
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[schema] slot=${scoped.slot} ${code}: ${message}`);
        return json({ error: code, message }, 503);
      }
    }

    /**
     * **建表触发点**：cf-api 开通租户时发一个普通请求过来（经 `ROUTER` service binding），
     * 门禁在上面已经跑完 ⇒ 空库到这里已经有表了。返回体只用于确认成功。
     *
     * 为什么是公开端点：它只对"当前 Host 解析到的那个库"做一次迁移检查，迁移完成后
     * 由 per-slot memo 兜住（热路径零 I/O），和首页一样便宜。
     */
    if (url.pathname === "/__schema/ready") {
      return json({ ok: true, mode: modeOf(rawEnv), slot: scoped.slot });
    }

    // 退订（邮件里点过来的链接）——不走 App CORS/会话，也不需要登录
    if (url.pathname === "/unsubscribe") {
      await ensureSchema(env.DB);
      return handleUnsubscribe(request, env);
    }

    // 支付回调（服务商过来）与 mock 演示页（浏览器直接打开）——不走 App CORS/会话
    if (url.pathname.startsWith("/api/pay/") || url.pathname.startsWith("/pay/")) {
      await ensureSchema(env.DB);
      const payResponse = await handlePayRoutes(request, env);
      if (payResponse) return payResponse;
    }

    if (url.pathname.startsWith("/api/")) {
      await ensureSchema(env.DB);
      // studio 身份：管理员 Cookie 鉴权 → 一次性票据 → `#t=` 跳转
      // （契约 `contracts/studio-identity.md`；site / app 两个 studio 共用这一个端点）
      if (url.pathname === "/api/studio/ticket") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        return handleStudioTicket(
          request,
          env,
          scoped.tenantId,
          await readAdminSession(env, request),
          request.headers.get("x-crm-request") === "1",
        );
      }
      /**
       * studio 绑定成功后回写成果仓（`app.repo`）。
       *
       * 凭据是入场时 CRM 签的 `aacc_…`（只在这个端点被接受，14 天，见 `app/access.ts`）
       * —— 不是租户的全权 API token，也不是可复用的通用凭据。
       */
      if (url.pathname === "/api/studio/app-bind") {
        return handleAppBind(request, env, scoped.tenantId);
      }
      if (url.pathname === "/api/studio/app-context") {
        return handleAppContext(request, env, scoped.tenantId);
      }

      // ── 站点 API v2：studio 渲染；CRM 只存源包/最终 output ──────────────
      if (url.pathname === "/api/site/v2/starter" && request.method === "GET") {
        const access = await verifySiteAccess(request, env, scoped.tenantId);
        if (!access) return json({ error: "site_access_invalid" }, 401);
        try {
          const starter = await buildStarter(env, url.origin);
          return json(starter);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return json(
            { error: message === "r2_not_configured" ? "r2_not_configured" : "starter_failed", message },
            503,
          );
        }
      }

      if (url.pathname === "/api/site/v2/releases" && request.method === "GET") {
        const access = await verifySiteAccess(request, env, scoped.tenantId);
        if (!access) return json({ error: "site_access_invalid" }, 401);
        return json({ releases: await listReleases(env, scoped.tenantId) });
      }

      const v2Source = /^\/api\/site\/v2\/releases\/(\d+)\/source$/.exec(url.pathname);
      if (v2Source && request.method === "GET") {
        const access = await verifySiteAccess(request, env, scoped.tenantId);
        if (!access) return json({ error: "site_access_invalid" }, 401);
        const pkg = await sourceOfRelease(env, scoped.tenantId, Number(v2Source[1]));
        if (!pkg) return json({ error: "release_source_not_found" }, 404);
        return json(pkg);
      }

      const v2Release = /^\/api\/site\/v2\/releases\/(\d+)$/.exec(url.pathname);
      if (v2Release && request.method === "GET") {
        const access = await verifySiteAccess(request, env, scoped.tenantId);
        if (!access) return json({ error: "site_access_invalid" }, 401);
        const release = await releaseOf(env, scoped.tenantId, Number(v2Release[1]));
        if (!release) return json({ error: "release_not_found" }, 404);
        return json(release);
      }

      const v2Asset = /^\/api\/site\/v2\/package\/assets\/([0-9a-f]{64})$/.exec(url.pathname);
      if (v2Asset && request.method === "GET") {
        const access = await verifySiteAccess(request, env, scoped.tenantId);
        if (!access) return json({ error: "site_access_invalid" }, 401);
        const obj = await packageAsset(env, `sha256:${v2Asset[1]}`);
        if (!obj) return json({ error: "asset_not_found" }, 404);
        return new Response(obj.body, {
          headers: {
            "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
            "cache-control": "public, max-age=300",
            etag: obj.httpEtag,
          },
        });
      }

      if (url.pathname === "/api/site/v2/rollback" && request.method === "POST") {
        const admin = await readAdminSession(env, request);
        if (!admin) return json({ error: "unauthorized" }, 401);
        let body: Record<string, unknown> = {};
        try {
          body = (await request.json()) as Record<string, unknown>;
        } catch {
          body = {};
        }
        const seq = Number(body.seq);
        if (!Number.isInteger(seq) || seq <= 0) return json({ error: "invalid_seq" }, 400);
        const released = await rollbackV2(env, scoped.tenantId, seq, (admin as { email?: string }).email ?? null);
        if (!released) return json({ error: "release_not_found" }, 404);
        return json({ ok: true, ...released });
      }

      if (url.pathname === "/api/site/v2/staging") {
        if (request.method !== "PUT" && request.method !== "DELETE") {
          return json({ error: "method_not_allowed" }, 405);
        }
        const access = await verifySiteAccess(request, env, scoped.tenantId);
        if (!access) return json({ error: "site_access_invalid" }, 401);
        const uploadId = url.searchParams.get("upload") ?? "";
        const badUpload = checkUploadId(uploadId);
        if (badUpload) return json({ error: "site_upload_invalid", message: badUpload }, 400);
        const path = url.searchParams.get("path") ?? "";
        const badPath = checkTemplatePath(path);
        if (badPath) return json({ error: "site_path_rejected", message: badPath }, 400);
        const key = stagingKey(scoped.tenantId, uploadId, path);
        if (request.method === "DELETE") {
          await env.SITES?.delete(key);
          return json({ ok: true });
        }
        if (!request.body) return json({ error: "site_staged_empty" }, 400);
        const obj = await env.SITES?.put(key, request.body, {
          httpMetadata: { contentType: contentTypeOfPath(path) },
        });
        if (!obj) return json({ error: "r2_not_configured" }, 503);
        return json({ ok: true, path, bytes: obj.size }, 201);
      }

      if (url.pathname === "/api/site/v2/publish") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        const access = await verifySiteAccess(request, env, scoped.tenantId);
        if (!access) return json({ error: "site_access_invalid" }, 401);
        let body: Record<string, unknown> = {};
        try {
          body = (await request.json()) as Record<string, unknown>;
        } catch {
          body = {};
        }
        const source = body.source as { manifest?: unknown; settings?: unknown } | undefined;
        const manifest = body.manifest as { output_sha?: unknown } | undefined;
        if (!source || typeof source !== "object" || !manifest || typeof manifest.output_sha !== "string") {
          return json({ error: "invalid_publish" }, 400);
        }
        const result = await publishV2(env, scoped.tenantId, {
          idemKey: String(body.idem_key ?? ""),
          source: source as never,
          sourceFiles: Array.isArray(body.sourceFiles) ? (body.sourceFiles as never) : [],
          files: Array.isArray(body.files) ? (body.files as never) : [],
          outputSha: manifest.output_sha,
          upload: typeof body.upload === "string" ? body.upload : undefined,
          sourceUpload: typeof body.sourceUpload === "string" ? body.sourceUpload : undefined,
          actor: "studio",
        });
        if (!result.ok) {
          return json(
            { error: result.code, message: result.message },
            result.code === "version_conflict" ? 409 : 400,
          );
        }
        return json({ ...result, public_url: siteUrlOf(env, request) });
      }

      if (url.pathname.startsWith("/api/admin")) {
        return handleAdminApi(request, env, scoped.tenantId);
      }
      if (url.pathname.startsWith("/api/app/v1")) {
        return handleAppApi(request, env);
      }
      if (url.pathname.startsWith("/api/site/")) {
        return json({ error: "not_found", message: "站点 API v2 见 /api/site/v2/*" }, 404);
      }
      return json(
        {
          error: "not_implemented",
          path: url.pathname,
          hint: "App 接口按 docs/contract.md 实现（登录/套餐/下单/取码）",
        },
        501,
      );
    }

    /**
     * 面板入口 = `/`：CRM 部署在自己的域名/面板域名上，没有理由让人记一层
     * `/admin`。构建输出仍落在 `admin/` 前缀下（`ADMIN_INDEX`），这只影响
     * 静态文件地址，不影响入口。
     *
     * 例外：自托管把官网配到别处（`SITE_URL`）时根路径归官网跳转，面板继续
     * 留在 `/admin/` —— 否则两边的入口会互相抢 `/`。
     */
    const route = panelRoute(url.pathname, env.SITE_URL);
    if (route.kind === "site") return Response.redirect(route.to, 302);
    if (route.kind === "redirect") {
      // 302 而不是 301：这条规则以后还可能再变，不该被浏览器永久记住。
      return Response.redirect(
        new URL(route.to + url.search, url).toString(),
        302,
      );
    }
    if (route.kind === "spa") {
      return env.ASSETS.fetch(
        new Request(new URL(ADMIN_INDEX, url).toString(), request),
      );
    }

    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;
    // SPA 深链接（`/plans`、`/settings`…）：非文件请求一律给 index.html，前端按
    // pathname 选页。`/api/*` 与 `/pay/*` 在上面已经分流，到不了这里。
    if (isSpaDeepLink(url.pathname)) {
      return env.ASSETS.fetch(
        new Request(new URL(ADMIN_INDEX, url).toString(), request),
      );
    }
    return asset;
  },

  /**
   * 定时任务：**一个时钟，三道门**（`wrangler.jsonc` 里只配了一个 cron）
   *
   * 每 2 分钟一次的 tick 是**泵的心跳**，不是"所有活每 2 分钟干一遍"：
   *
   *   门 B（每小时）—— `last_hourly_run` 距今 ≥55 分钟才跑，**并且独占这一 tick**。
   *       跑的是一次性重活：补落账（provisioning 重试）、周期结算、到期礼包探测。
   *       独占是为了不让它被 25 秒预算切成半截（结算可能扫上千行）。
   *   门 A（其余 tick）—— 有界的小片：
   *       ① 查单：只查"到点该查"的 pending 单（退避曲线，`payments/poll.ts`）；
   *       ② 通知泵：按日配额发 `notices`（用尽自动顺延次日）。
   *
   * 为什么不用"分钟数匹配"判断整点：部署/异常漏掉一次 tick 就要再等一小时；
   * 用**上次执行时间**做门是自愈的（漏了就下一 tick 补）。
   */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    /**
     * 多租户模式下**没有"当前租户"**：cron 打进来时不知道要为哪个库干活。
     * 定时任务在 SaaS 下由 cf-api（或按 slot 逐个调度）负责，这里直接跳过，
     * 绝不对着一片里"某一个随便的库"跑结算（那会写错租户的数据）。
     * 自部署（single）行为完全不变。
     */
    if (modeOf(env as unknown as { MODE?: string }) === "multi") {
      console.warn("[scheduled] MODE=multi 时不在 Worker 内跑定时任务（由平台侧调度）");
      return;
    }
    await ensureSchema(env.DB);
    const now = new Date();

    // ── 门 B：每小时重活（独占这一 tick）──
    if (await dueForHourly(env, now)) {
      await markHourlyRun(env, now);
      ctx.waitUntil(
        // 先补落账：付款成功但 cf-api 没通时，订单停在 provisioning，用户拿不到码
        retryProvisioning(env)
          .then((report) => {
            if (report.retried || report.failed) {
              console.log(`[provision] retried=${report.retried} failed=${report.failed}`);
            }
          })
          .catch((e: unknown) => console.error("[provision] 重试失败", e)),
      );
      ctx.waitUntil(
        runSettlement(env)
          .then((report) => {
            if (report.settled || report.failed) {
              console.log(
                `[settle] scanned=${report.scanned} settled=${report.settled} failed=${report.failed}`,
              );
            }
            if (report.failed) console.warn(`[settle] errors: ${report.errors.join(" | ")}`);
          })
          .catch((e: unknown) => console.error("[settle] 失败", e)),
      );
      // 注意：**没有"到期礼包"这一步**了 —— 礼包是拉取模型，
      // `audience='expiring'` 只是"谁能在货架上看到它"的条件，
      // 由 `listGiftShelf` 在用户来取时现算，不需要提前发出去。
      return;
    }

    // ── 门 A：查单（钱的事优先级最高）──
    ctx.waitUntil(
      pollPendingOrders(env)
        .then((report) => {
          if (report.paid || report.expired || report.failed) {
            console.log(
              `[poll] scanned=${report.scanned} paid=${report.paid} expired=${report.expired} failed=${report.failed}`,
            );
          }
          if (report.errors.length) console.warn(`[poll] ${report.errors.join(" | ")}`);
        })
        .catch((e: unknown) => console.error("[poll] 查单失败", e)),
    );

    // ── 门 A：Google consume 重试（已 paid 但 consume 失败的单；漏了 3 天自动退款）──
    ctx.waitUntil(
      retryGoogleConsumes(env)
        .then((report) => {
          if (report.consumed || report.failed || report.skipped) {
            console.log(
              `[iap-consume] scanned=${report.scanned} consumed=${report.consumed} failed=${report.failed} skipped=${report.skipped}`,
            );
          }
          if (report.errors.length) console.warn(`[iap-consume] ${report.errors.join(" | ")}`);
        })
        .catch((e: unknown) => console.error("[iap-consume] consume 重试失败", e)),
    );

    // 没有"批量发放"这一步：拉取模型下没有任何要提前发出去的行。
    // 通知泵只负责**收据**（用户自己领了之后才可能写行）。

    // ── 门 A：通知泵（按日配额；用尽自动顺延次日）──
    ctx.waitUntil(
      sendPendingNotices(env)
        .then((report) => {
          if (report.sent || report.failed || report.deferred) {
            console.log(
              `[notice] sent=${report.sent} suppressed=${report.suppressed} failed=${report.failed} deferred=${report.deferred} quota_left=${report.quotaLeft}`,
            );
          }
          if (report.errors.length) console.warn(`[notice] errors: ${report.errors.join(" | ")}`);
        })
        .catch((e: unknown) => console.error("[notice] 发送失败", e)),
    );
  },
} satisfies ExportedHandler<Env>;
