/**
 * **发布**：把「一份模板 + 一份设置」渲染成输出，记一个版本号，**最后一步**切 KV 指针。
 *
 * 契约 `site-studio.md` §1 / §5：
 *
 *   · **发布记录** = 模板快照（`template_sha`）+ 设置快照（`settings_sha`）+ 输出
 *     （`output_sha`），不可变；版本号只来自这里。
 *   · **线上** = 当前发布记录的输出；指针只切 `releaseSeq` / `outputSha`。
 *   · **回滚** = 把指针切回某一版的输出，**不重渲染**（快照字节已经在了）。
 *
 * 设置不再是"全局事实"：它随草稿走，发布时快照到 `cfg/<tenant>/<sha>.json`。
 * 所以"改设置"不再是线上动作，"发布"才是。
 *
 * 四条纪律：
 *  1. **渲染只发生在发布时**：`site-serve` 只做「读指针 → 取 `art/<sha>/` 的文件」。
 *  2. **顺序不可交换**：输出全量写完、发布记录插好，**最后**才切指针。任何一步失败，
 *     线上仍是上一版。
 *  3. **输出按内容寻址**：`art/<output_sha>/`，写进去就不再改 —— 于是"发布中途失败"
 *     与"回滚时读到的半新半旧"都不可能发生。
 *  4. **幂等键 = 渲染后的整版内容**（studio 算的 `contentSha`）：同内容重复提交返回
 *     **已有** `seq`。版本号是租户唯一看到的数字，双击/重试不许让它跳号。
 *
 * 与 cf-api 的分工：域名/证书/KV 写穿归 cf-api；**站点输出与 active 指针归这里**。
 */
import { artPrefix, renderSite } from "./render-site";
import {
  EMPTY_COLLECTIONS,
  STARTER_SETTINGS,
  normalizeDraftSettings,
  writeSettingsSnapshot,
} from "./settings";
import { defaultTemplateSha } from "./template-store";

import type { DraftSettings } from "./settings";
import type { Env } from "../env";

export interface PublishInput {
  /**
   * 发哪一份模板。
   *
   * 不传 = 用**最近一次发布的那一份**（后台只改设置、不改源文件时的路径）；
   * 从来没有过发布 = 用当前部署的默认模板。
   */
  templateSha?: string;
  /** 这次发布用的设置（studio 草稿值）；HTTP 路由强制要求，内部调用缺省用起始设置 */
  settings?: DraftSettings;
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
  /** 这次发布用的设置快照 */
  settingsSha: string;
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
 * 线上指针：**当前发布记录 + 它的输出**。
 *
 *   · `releaseSeq` → `site_releases.seq`（哪一次发布 = 哪一份完整快照）
 *   · `outputSha` → `art/<sha>/`（该快照渲染出的字节）
 *
 * 没有 `settingsRev`：设置已经是发布记录的一部分；线上字节永远等于当前记录的
 * `output_sha`，不再需要第二个版本号来解释"线上到底是什么"。
 */
export interface SitePointer {
  releaseSeq: number | null;
  outputSha: string;
  renderedAt: string;
}

/** 指针 key：`site-serve` 读的就是它 */
export const activeKey = (tenantId: string): string => `site:${tenantId}:active`;

/** 读指针；没发布过就是 `null`。 */
export async function readPointer(env: Env, tenantId: string): Promise<SitePointer | null> {
  if (!env.HOSTS) return null;
  const raw = (await env.HOSTS.get(activeKey(tenantId), "json")) as Partial<SitePointer> | null;
  if (!raw || !raw.outputSha) return null;
  return {
    releaseSeq: typeof raw.releaseSeq === "number" ? raw.releaseSeq : null,
    outputSha: raw.outputSha,
    renderedAt: String(raw.renderedAt ?? ""),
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
  settingsSha: string;
  outputSha: string;
  defaultTemplateSha: string;
}

/** 最近一次发布（没有就是 null） */
export async function latestRelease(env: Env, tenantId: string): Promise<ReleaseRow | null> {
  const row = await env.DB.prepare(
    `SELECT seq, template_sha, settings_sha, output_sha, default_template_sha FROM site_releases
      WHERE tenant_id = ? ORDER BY seq DESC LIMIT 1`,
  )
    .bind(tenantId)
    .first<{
      seq: number;
      template_sha: string;
      settings_sha: string;
      output_sha: string;
      default_template_sha: string;
    }>();
  return row
    ? {
        seq: Number(row.seq),
        templateSha: row.template_sha,
        settingsSha: String(row.settings_sha ?? ""),
        outputSha: row.output_sha,
        defaultTemplateSha: row.default_template_sha,
      }
    : null;
}

/** 某一版发布记录（回滚要用它的模板重渲染） */
async function releaseOf(env: Env, tenantId: string, seq: number): Promise<ReleaseRow | null> {
  const row = await env.DB.prepare(
    `SELECT seq, template_sha, settings_sha, output_sha, default_template_sha FROM site_releases
      WHERE tenant_id = ? AND seq = ?`,
  )
    .bind(tenantId, seq)
    .first<{
      seq: number;
      template_sha: string;
      settings_sha: string;
      output_sha: string;
      default_template_sha: string;
    }>();
  return row
    ? {
        seq: Number(row.seq),
        templateSha: row.template_sha,
        settingsSha: String(row.settings_sha ?? ""),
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
      `SELECT seq, template_sha, settings_sha, output_sha, default_template_sha, files, bytes FROM site_releases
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
        settingsSha: String(hit.settings_sha ?? ""),
        outputSha: String(hit.output_sha),
        defaultTemplateSha: String(hit.default_template_sha),
        // 幂等命中没重新渲染：S2 是"这次渲染"的结论，这里不猜（空 = 不提示）
        unusedSettings: [],
        idempotent: true,
      };
    }
  }

  // ── 3) 设置：校验后写快照（发布记录必须有设置）──────────────────────
  const normalized = normalizeDraftSettings(
    input.settings ?? { values: STARTER_SETTINGS, collections: EMPTY_COLLECTIONS },
  );
  if (!normalized.ok) return err(normalized.code, normalized.message);
  const settings = normalized.settings;
  const settingsSha = await writeSettingsSnapshot(env, tenantId, settings);
  if (!settingsSha) {
    return err("r2_not_configured", "没有绑定 SITES（R2）：设置快照无处可放。见 docs/self-host.md 的站点一节");
  }

  // ── 4) 渲染：写内容寻址的 `art/<sha>/`（设计 + 设置快照 → 字节）──────
  const rendered = await renderSite(env, tenantId, {
    apiBase: input.apiBase ?? "",
    templateSha: sha,
    settings,
    ...(input.brandFallback ? { brandFallback: input.brandFallback } : {}),
  });
  if (!rendered.ok) {
    return err(rendered.code, rendered.message, rendered.issues);
  }

  // ── 5) 版本号：以 D1 为准（KV 只是指针，不能当计数器用）──────────────
  const maxRow = await env.DB.prepare(
    `SELECT COALESCE(MAX(seq), 0) AS n FROM site_releases WHERE tenant_id = ?`,
  )
    .bind(tenantId)
    .first<{ n: number }>();
  const version = Number(maxRow?.n ?? 0) + 1;

  // ── 6) 记账。seq 唯一索引会挡住并发发布撞号 ────────────────────────
  try {
    await env.DB.prepare(
      `INSERT INTO site_releases
         (tenant_id, seq, template_sha, settings_sha, output_sha, default_template_sha, files, bytes, idem_key, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        tenantId,
        version,
        sha,
        settingsSha,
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

  // ── 7) **最后一步**：切指针（site-serve 的指针缓存 5 s，最多 5 秒生效）──
  await switchPointer(
    env,
    tenantId,
    { releaseSeq: version, outputSha: rendered.outputSha, renderedAt: new Date().toISOString() },
    "publish",
    input.actor ?? input.trigger ?? null,
  );

  return {
    ok: true,
    version,
    files: rendered.files,
    bytes: rendered.bytes,
    templateSha: sha,
    settingsSha,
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

export type RollbackResult =
  | {
      ok: true;
      /** 切到哪一版 */
      releaseSeq: number;
      /** 这一版的输出（线上字节） */
      outputSha: string;
      renderedAt: string;
    }
  | { ok: false; code: string; message: string; issues?: string[] };

/**
 * 回滚：把指针切回某一版的输出。
 *
 * 发布记录是不可变快照（模板 + 设置 + 输出），所以回滚**不重渲染**——直接用
 * 那一版的 `art/<output_sha>/`。这也是"线上 = 当前发布记录"的直接结果。
 */
export async function rollbackSite(
  env: Env,
  tenantId: string,
  seq: number,
  input: { actor: string | null },
): Promise<RollbackResult> {
  if (!env.HOSTS) return { ok: false, code: "kv_not_configured", message: "没有绑定 HOSTS（KV）" };
  if (!env.SITES) return { ok: false, code: "r2_not_configured", message: "没有绑定 SITES（R2）" };
  const release = await releaseOf(env, tenantId, seq);
  if (!release) {
    return { ok: false, code: "unknown_version", message: `没有 ${seq} 这一版` };
  }
  const exists = await env.SITES.head(`${artPrefix(release.outputSha)}index.html`);
  if (!exists) {
    return {
      ok: false,
      code: "output_missing",
      message: `第 ${seq} 版的输出在 R2 里找不到了，不能回滚到它`,
    };
  }
  const renderedAt = new Date().toISOString();
  await switchPointer(
    env,
    tenantId,
    { releaseSeq: seq, outputSha: release.outputSha, renderedAt },
    "rollback",
    input.actor,
  );
  return { ok: true, releaseSeq: seq, outputSha: release.outputSha, renderedAt };
}

export interface SiteState {
  /** 当前线上发布版本；从未发布过是 null */
  active: number | null;
  /** 模板从哪来：`release:v7` = 线上那一版；`default` = 还没发布过 */
  templateFrom: string;
  /** 线上正在服务的那份输出（`art/<sha>/`）+ 它是什么时候渲染的 */
  live: { outputSha: string; renderedAt: string } | null;
  /** 最近若干版，最新在前 */
  releases: {
    seq: number;
    template_sha: string;
    settings_sha: string;
    output_sha: string;
    files: number;
    bytes: number;
    created_at: string;
  }[];
}

export async function siteState(env: Env, tenantId: string): Promise<SiteState> {
  const pointer = await readPointer(env, tenantId);

  const rows = await env.DB.prepare(
    `SELECT seq, template_sha, settings_sha, output_sha, files, bytes, created_at
       FROM site_releases WHERE tenant_id = ? ORDER BY seq DESC LIMIT 20`,
  )
    .bind(tenantId)
    .all<{
      seq: number;
      template_sha: string;
      settings_sha: string;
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
      ? { outputSha: pointer.outputSha, renderedAt: pointer.renderedAt }
      : null,
    releases: rows.results ?? [],
  };
}
