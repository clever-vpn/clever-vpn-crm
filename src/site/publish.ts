/**
 * **发布**：把「一份模板 + 当前设置」渲染成输出，记一个版本号，**最后一步**切 KV 指针。
 *
 * 契约 `site-studio.md` §0.1（Contract 16）：
 *
 *   · **发布** = 模板发布：有签收、产生版本号（`site_releases` 一行）、切指针。
 *   · **渲染** = 用现在的设置把现在这份模板渲染一遍（`src/site/render-site.ts`），不记账。
 *
 * 设置一改就要重渲染（`rerenderSite`），指针只换 `output_sha`，`release_seq` 不动
 * —— 换一个主色不该占一个发布版本号。回滚反过来：`release_seq` 指回旧模板，
 * 用**当前**设置重渲染（模板回滚、设置不回滚）。
 *
 * 四条纪律：
 *  1. **渲染只发生在渲染时**：`site-serve` 只做「读指针 → 取 `art/<sha>/` 的文件」。
 *  2. **顺序不可交换**：输出全量写完、发布记录插好，**最后**才切指针。任何一步失败，
 *     线上仍是上一版。
 *  3. **输出按内容寻址**：`art/<output_sha>/`，写进去就不再改 —— 于是"发布中途失败"
 *     与"回滚时读到的半新半旧"都不可能发生。
 *  4. **幂等键 = 渲染后的整版内容**（studio 算的 `contentSha`）：同内容重复提交返回
 *     **已有** `seq`。版本号是租户唯一看到的数字，双击/重试不许让它跳号。
 *
 * 与 cf-api 的分工：域名/证书/KV 写穿归 cf-api；**站点输出与 active 指针归这里**。
 */
import { renderSite } from "./render-site";
import { readSiteSettings } from "./settings";
import { defaultTemplateSha } from "./template-store";

import type { RenderResult } from "./render-site";
import type { Env } from "../env";

export interface PublishInput {
  /**
   * 发哪一份模板。
   *
   * 不传 = 用**最近一次发布的那一份**（后台只改设置、不改源文件时的路径）；
   * 从来没有过发布 = 用当前部署的默认模板。
   */
  templateSha?: string;
  /** 触发者（写进发布记录，便于"这版是谁发的"） */
  actor?: string | null;
  /** 谁发起的：`studio` / `crm`（只作审计） */
  trigger?: "studio" | "crm";
  /**
   * 幂等键：studio 传的 `contentSha`（渲染后的整版内容）。
   *
   * 同一个键重复发布 ⇒ 返回已有 `seq`（`idempotent: true`），不新增版本。
   * 空 = 不判幂等（后台"再发一版"这种显式动作）。
   */
  idemKey?: string;
  /** 站点名为空时的兜底名（一般是 CRM 自己的品牌名） */
  brandFallback?: string;
  /**
   * 站点调 CRM 的基址（= CRM 自己的 origin）。
   *
   * **必须由发布方给**：`/_crm/config.js` 在渲染时写死它，站点与 CRM 不同域，
   * 发上去之后没人能改。
   */
  apiBase?: string;
}

export interface PublishOk {
  ok: true;
  /** 对外唯一版本号 `v<version>` */
  version: number;
  files: number;
  bytes: number;
  /** 这次发布的模板 */
  templateSha: string;
  /** 这版输出的地址（`art/<sha>/` 的那个 sha） */
  outputSha: string;
  /** S2：设了值但这份模板没用到（见 `render.ts` 的 `unusedOf`） */
  unusedSettings: string[];
  /** 血缘戳：建站时那个默认模板 */
  defaultTemplateSha: string;
  /** 同内容重复发布 ⇒ true（返回的是已有版本） */
  idempotent: boolean;
}

export interface PublishErr {
  ok: false;
  code: string;
  message: string;
  /** L0 闸门的具体问题；前端可直接展示 */
  issues?: string[];
}

export type PublishResult = PublishOk | PublishErr;

const err = (code: string, message: string, issues?: string[]): PublishErr => ({
  ok: false,
  code,
  message,
  ...(issues ? { issues } : {}),
});

/**
 * 线上指针：**设计是哪一版 + 线上跑的是哪份输出**。
 *
 * 两个 sha 各管一件事，合起来才能"模板回滚、设置不回滚"：
 *   · `release_seq` → `site_releases.seq`（哪一次发布）
 *   · `output_sha` → `art/<sha>/`（哪份渲染结果，已经带上当时的设置）
 *
 * `rendered_at` / `settings_rev` 是给后台显示「最后渲染 …，设置 rev N」用的 ——
 * 不建表（D5）：它们是这次渲染的事实，跟着指针走正好。
 */
export interface SitePointer {
  releaseSeq: number | null;
  outputSha: string;
  renderedAt: string;
  settingsRev: number;
}

/** 指针 key：`site-serve` 读的就是它 */
export const activeKey = (tenantId: string): string => `site:${tenantId}:active`;

/**
 * 读指针；没发布过就是 `null`。
 *
 * 旧 KV 里是 `artifactSha` / `bakedAt`（输出侧改名之前写下的）：这里**双读**，
 * 让线上站点在改名这一版继续能服务。新发布会写 `outputSha` / `renderedAt`；
 * 所有测试租户重新发布后，`artifactSha` / `bakedAt` 两个兼容分支就可以删。
 */
export async function readPointer(env: Env, tenantId: string): Promise<SitePointer | null> {
  if (!env.HOSTS) return null;
  const raw = (await env.HOSTS.get(activeKey(tenantId), "json")) as
    | (Partial<SitePointer> & { artifactSha?: unknown; bakedAt?: unknown })
    | null;
  const outputSha =
    typeof raw?.outputSha === "string"
      ? raw.outputSha
      : typeof raw?.artifactSha === "string"
        ? raw.artifactSha
        : "";
  if (!raw || !outputSha) return null;
  return {
    releaseSeq: typeof raw.releaseSeq === "number" ? raw.releaseSeq : null,
    outputSha,
    renderedAt: String(raw.renderedAt ?? raw.bakedAt ?? ""),
    settingsRev: Number(raw.settingsRev ?? 0),
  };
}

/** 只写指针（**不写审计**）：重渲染用它，因为发布版本没变 */
async function writePointer(env: Env, tenantId: string, pointer: SitePointer): Promise<void> {
  if (!env.HOSTS) return;
  await env.HOSTS.put(activeKey(tenantId), JSON.stringify(pointer));
}

interface ReleaseRow {
  seq: number;
  templateSha: string;
  outputSha: string;
  defaultTemplateSha: string;
}

/** 最近一次发布（没有就是 null） */
export async function latestRelease(env: Env, tenantId: string): Promise<ReleaseRow | null> {
  const row = await env.DB.prepare(
    `SELECT seq, template_sha, output_sha, default_template_sha FROM site_releases
      WHERE tenant_id = ? ORDER BY seq DESC LIMIT 1`,
  )
    .bind(tenantId)
    .first<{ seq: number; template_sha: string; output_sha: string; default_template_sha: string }>();
  return row
    ? {
        seq: Number(row.seq),
        templateSha: row.template_sha,
        outputSha: row.output_sha,
        defaultTemplateSha: row.default_template_sha,
      }
    : null;
}

/** 某一版发布记录（回滚要用它的模板重渲染） */
async function releaseOf(env: Env, tenantId: string, seq: number): Promise<ReleaseRow | null> {
  const row = await env.DB.prepare(
    `SELECT seq, template_sha, output_sha, default_template_sha FROM site_releases
      WHERE tenant_id = ? AND seq = ?`,
  )
    .bind(tenantId, seq)
    .first<{ seq: number; template_sha: string; output_sha: string; default_template_sha: string }>();
  return row
    ? {
        seq: Number(row.seq),
        templateSha: row.template_sha,
        outputSha: row.output_sha,
        defaultTemplateSha: row.default_template_sha,
      }
    : null;
}

/**
 * 发布一版。
 *
 * 顺序：渲染（写 `art/<sha>/`）→ 分配版本号 → 插发布记录 → **最后**切指针。
 * 任何一步失败，线上仍是上一版，发布记录也不会多一行。
 */
export async function publishSite(
  env: Env,
  tenantId: string,
  input: PublishInput = {},
): Promise<PublishResult> {
  if (!env.SITES) {
    return err("r2_not_configured", "没有绑定 SITES（R2）：站点输出无处可放。见 docs/self-host.md 的站点一节");
  }
  if (!env.HOSTS) {
    return err("kv_not_configured", "没有绑定 HOSTS（KV）：发布完切不了指针，站点点不开");
  }
  if (!tenantId) return err("no_tenant", "拿不到租户 ID，不知道往哪个前缀写");

  // ── 1) 这次发哪份模板：显式给的 > 上次发的 ──────────────────────────
  const defaultSha = await defaultTemplateSha();
  const latest = await latestRelease(env, tenantId);
  const wanted = (input.templateSha ?? "").trim();
  const sha = wanted || latest?.templateSha || "";

  /**
   * **默认模板不是可发布的内容**：它只是设计器里的起点。
   *
   * 判据是"**有没有租户模板**"，不是"这份模板像不像默认模板"：
   *
   *   · 后台「发布站点」不带源文件，只能重发已有模板 —— 新站点没有模板，
   *     拒绝（否则点一下就能把通用模板发上线，租户会以为"这就是我的站"）；
   *   · 设计器发布**先交**一份租户模板（`tpl/<sha>/`）再发。哪怕一个字都没改
   *     （内容与默认模板逐字节相同、sha 也相同），那也是一份**签收过的**模板 ——
   *     拦它等于"让用户先随便改一个字才能发布第一版"，没有道理。
   */
  if (!sha) {
    return err(
      "no_template",
      "还没有模板：新站点要在设计器里发布第一版（后台不能直接发布起点模板）",
    );
  }

  // ── 2) 幂等：同键直接返回已有版本（不新增、不重写字节）────────────────
  //
  //   **只认最新那一版**。幂等说的是"同一个请求重复提交"，不是"内容等于历史上
  //   某一版"：租户把站点改回三天前的样子再发布，是**一次新的发布**，该产生新
  //   版本并把指针挪过去。早先按 `idem_key` 全表查，改回旧内容会命中旧那一行
  //   —— 于是接口回 200 + 旧 seq、指针不动，界面上"发布成功"而线上没变。
  const idemKey = (input.idemKey ?? "").trim();
  if (idemKey) {
    const hit = await env.DB.prepare(
      `SELECT seq, template_sha, output_sha, default_template_sha, files, bytes FROM site_releases
        WHERE tenant_id = ? AND idem_key = ? ORDER BY seq DESC LIMIT 1`,
    )
      .bind(tenantId, idemKey)
      .first<Record<string, unknown>>();
    if (hit && (!latest || Number(hit.seq) === Number(latest.seq))) {
      return {
        ok: true,
        version: Number(hit.seq),
        files: Number(hit.files),
        bytes: Number(hit.bytes),
        templateSha: String(hit.template_sha),
        outputSha: String(hit.output_sha),
        defaultTemplateSha: String(hit.default_template_sha),
        // 幂等命中没重新渲染：S2 是"这次渲染"的结论，这里不猜（空 = 不提示）
        unusedSettings: [],
        idempotent: true,
      };
    }
  }

  // ── 3) 渲染：写内容寻址的 `art/<sha>/`（设计 + 当前设置 → 字节）──────
  const rendered = await renderSite(env, tenantId, {
    apiBase: input.apiBase ?? "",
    templateSha: sha,
    ...(input.brandFallback ? { brandFallback: input.brandFallback } : {}),
  });
  if (!rendered.ok) {
    return err(rendered.code, rendered.message, rendered.issues);
  }

  // ── 4) 版本号：以 D1 为准（KV 只是指针，不能当计数器用）──────────────
  const maxRow = await env.DB.prepare(
    `SELECT COALESCE(MAX(seq), 0) AS n FROM site_releases WHERE tenant_id = ?`,
  )
    .bind(tenantId)
    .first<{ n: number }>();
  const version = Number(maxRow?.n ?? 0) + 1;

  // ── 5) 记账。seq 唯一索引会挡住并发发布撞号 ────────────────────────
  try {
    await env.DB.prepare(
      `INSERT INTO site_releases
         (tenant_id, seq, template_sha, output_sha, default_template_sha, files, bytes, idem_key, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        tenantId,
        version,
        sha,
        rendered.outputSha,
        defaultSha,
        rendered.files,
        rendered.bytes,
        idemKey,
        input.actor ?? input.trigger ?? null,
        new Date().toISOString(),
      )
      .run();
  } catch {
    return err("version_conflict", "有人同时在发布，请重试");
  }

  // ── 6) **最后一步**：切指针（site-serve 的指针缓存 5 s，最多 5 秒生效）──
  await switchPointer(
    env,
    tenantId,
    { releaseSeq: version, outputSha: rendered.outputSha, renderedAt: new Date().toISOString(), settingsRev: rendered.settingsRev },
    "publish",
    input.actor ?? input.trigger ?? null,
  );

  return {
    ok: true,
    version,
    files: rendered.files,
    bytes: rendered.bytes,
    templateSha: sha,
    outputSha: rendered.outputSha,
    defaultTemplateSha: defaultSha,
    unusedSettings: rendered.unusedSettings,
    idempotent: false,
  };
}

/**
 * 切指针 + 写审计。
 *
 * **回滚不产生新版本**，所以"线上曾经变过"只能靠 `site_pointer_log` 回答；少了它，
 * 事后查不出"谁在什么时候把线上从 v3 切回 v2"（契约 §0.1.3）。
 */
export async function switchPointer(
  env: Env,
  tenantId: string,
  next: SitePointer,
  reason: "publish" | "rollback",
  actor: string | null,
): Promise<void> {
  const before = await readPointer(env, tenantId);
  await env.DB.prepare(
    `INSERT INTO site_pointer_log (tenant_id, from_seq, to_seq, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      tenantId,
      before?.releaseSeq ?? null,
      next.releaseSeq,
      reason,
      actor,
      new Date().toISOString(),
    )
    .run();
  await writePointer(env, tenantId, next);
}

export type RerenderResult =
  | {
      ok: true;
      /** 这次真的重渲染了吗（从没发布过 = false：没有线上模板可烘） */
      rendered: boolean;
      outputSha: string | null;
      renderedAt: string | null;
      settingsRev: number;
      /** S2：设了值但模板没用到（没渲染时为空） */
      unusedSettings: string[];
    }
  | { ok: false; code: string; message: string; issues?: string[] };

/**
 * **重渲染**：用**现在的设置**把**线上那一份设计**重新渲染一遍。
 *
 * 触发点：保存设置之后（`PUT /api/site/settings` 与后台同一件事）。发布版本不动
 * —— 换颜色不是发新版；线上指针只换 `output_sha`，`site-serve` 5 秒内就换成新的。
 *
 * 还没发布过 ⇒ 什么都不做（没有线上模板可烘）：第一次发布才产生 v1。
 */
export async function rerenderSite(
  env: Env,
  tenantId: string,
  input: { apiBase: string; brandFallback?: string },
): Promise<RerenderResult> {
  const settings0 = await readSiteSettings(env);
  const pointer = await readPointer(env, tenantId);
  if (!pointer || pointer.releaseSeq === null) {
    return {
      ok: true,
      rendered: false,
      outputSha: null,
      renderedAt: null,
      settingsRev: settings0.rev,
      unusedSettings: [],
    };
  }
  const release = await releaseOf(env, tenantId, pointer.releaseSeq);
  if (!release) {
    return {
      ok: false,
      code: "template_missing",
      message: `线上指的是第 ${pointer.releaseSeq} 版，但发布记录里没有它（数据库被清过？）`,
    };
  }

  const rendered = await renderSite(env, tenantId, {
    apiBase: input.apiBase,
    templateSha: release.templateSha,
    ...(input.brandFallback ? { brandFallback: input.brandFallback } : {}),
  });
  if (!rendered.ok) {
    // 设置已经存下了，但渲染不出来：指针不动，线上继续服务上一份输出。
    // 调用方要把这句话如实告诉租户（"设置已保存，但线上没换"）。
    return { ok: false, code: rendered.code, message: rendered.message, ...(rendered.issues ? { issues: rendered.issues } : {}) };
  }

  const renderedAt = new Date().toISOString();
  await writePointer(env, tenantId, {
    releaseSeq: pointer.releaseSeq,
    outputSha: rendered.outputSha,
    renderedAt,
    settingsRev: rendered.settingsRev,
  });
  return {
    ok: true,
    rendered: true,
    outputSha: rendered.outputSha,
    renderedAt,
    settingsRev: rendered.settingsRev,
    unusedSettings: rendered.unusedSettings,
  };
}

/** 回滚：设计回到 `seq`，但用**当前**设置重渲染（身份不回滚） */
export async function rollbackSite(
  env: Env,
  tenantId: string,
  seq: number,
  input: { apiBase: string; actor: string | null; brandFallback?: string },
): Promise<RerenderResult> {
  if (!env.HOSTS) return { ok: false, code: "kv_not_configured", message: "没有绑定 HOSTS（KV）" };
  const release = await releaseOf(env, tenantId, seq);
  if (!release) {
    return { ok: false, code: "unknown_version", message: `没有 ${seq} 这一版` };
  }
  const rendered = await renderSite(env, tenantId, {
    apiBase: input.apiBase,
    templateSha: release.templateSha,
    ...(input.brandFallback ? { brandFallback: input.brandFallback } : {}),
  });
  if (!rendered.ok) return rendered;

  const renderedAt = new Date().toISOString();
  await switchPointer(
    env,
    tenantId,
    { releaseSeq: seq, outputSha: rendered.outputSha, renderedAt, settingsRev: rendered.settingsRev },
    "rollback",
    input.actor,
  );
  return {
    ok: true,
    rendered: true,
    outputSha: rendered.outputSha,
    renderedAt,
    settingsRev: rendered.settingsRev,
    unusedSettings: rendered.unusedSettings,
  };
}

export interface SiteState {
  /** 当前线上发布版本；从未发布过是 null */
  active: number | null;
  /** 模板从哪来：`release:v7` = 线上那一版；`default` = 还没发布过 */
  templateFrom: string;
  /** 线上正在服务的那份输出（`art/<sha>/`）+ 它是什么时候、用哪版设置烘出来的 */
  live: { outputSha: string; renderedAt: string; settingsRev: number } | null;
  /** 最近若干版，最新在前 */
  releases: {
    seq: number;
    template_sha: string;
    output_sha: string;
    files: number;
    bytes: number;
    created_at: string;
  }[];
}

export async function siteState(env: Env, tenantId: string): Promise<SiteState> {
  const pointer = await readPointer(env, tenantId);

  const rows = await env.DB.prepare(
    `SELECT seq, template_sha, output_sha, files, bytes, created_at
       FROM site_releases WHERE tenant_id = ? ORDER BY seq DESC LIMIT 20`,
  )
    .bind(tenantId)
    .all<{
      seq: number;
      template_sha: string;
      output_sha: string;
      files: number;
      bytes: number;
      created_at: string;
    }>();

  const active = pointer?.releaseSeq ?? null;
  return {
    active,
    templateFrom: active ? `release:v${active}` : "default",
    live: pointer
      ? {
          outputSha: pointer.outputSha,
          renderedAt: pointer.renderedAt,
          settingsRev: pointer.settingsRev,
        }
      : null,
    releases: rows.results ?? [],
  };
}
