/**
 * 模板**入库前**的校验（契约 `site-studio.md` §4、§5.1）。
 *
 * 一句话：把 studio 交上来的文件变成"内容寻址的模板"，只做校验 + 存字节，
 * **不分配版本号**（那是发布记录的事，见 `publish.ts`）。
 *
 * 这个文件几乎全是**校验**，因为它是唯一一个"外部内容进入我们存储"的入口：
 *
 *   · `engine` 不一致 ⇒ `409 site_engine_changed`。预览后 CRM 换过引擎，刷新预览再发。
 *   · `contract` 不一致 ⇒ 拒。模板引用的字段在当前契约里没了，不做"尽力渲染"。
 *   · 逐文件 `sha256`/`bytes` 与 `content_b64` 不符 ⇒ 拒。**整包拒**，不留半份。
 *   · 用**当前数据**渲染一遍 `.html`：出现 `missing` 路径（H1）⇒ 拒，并列出路径。
 *   · 渲染结果算一次 `output_sha256`，与 `manifest.preview.output_sha256` 比
 *     （§5.1）。不相等 = 租户看到的和真实数据渲染出来的不是同一页 ⇒ 拒。
 *
 * 校验顺序是刻意的：**先便宜后昂贵**（形状 → 摘要 → 渲染），渲染只发生在前面都过了之后。
 */

import { ENGINE_ID } from "./engine.generated";
import { SITE_CONTRACT, siteCapabilities } from "./meta";
import { renderTemplate } from "./render.mjs";
import { ALLOWED_EXT } from "./render-site";
import { EMPTY_COLLECTIONS, STARTER_SETTINGS, buildScope } from "./settings";
import type { DraftSettings } from "./settings";
import { SITE_LIMITS } from "./limits";
import { checkTemplatePath, storeTemplate } from "./template-store";
import { CHECK_ID } from "./check.meta.generated";
import { runChecks } from "./check.run.generated.mjs";
import { TEXT_EXT } from "./check/files";

import type { TemplateFileInput } from "./template-store";
import type { Env } from "../env";

const enc = new TextEncoder();

/**
 * 暂存区：`staging/<tenant>/<upload>/<path>`。
 *
 * 只管"这一批要发上去但还没入库的字节"。发布成功后就删；万一中途失败，R2 生命周期
 * 规则会兜底（不写清理作业）。
 */
export const stagingPrefix = (tenantId: string, uploadId: string): string =>
  `staging/${tenantId}/${uploadId}/`;

export const stagingKey = (
  tenantId: string,
  uploadId: string,
  path: string,
): string => `${stagingPrefix(tenantId, uploadId)}${path}`;

/** 批次号是别人给的：只收小写字母数字，且长度可控 */
export const checkUploadId = (id: string): string | null =>
  /^[a-z0-9]{8,64}$/.test(id) ? null : "批次号只允许 8–64 位小写字母数字";

/** 平台保留前缀：模板不许占（H4），交上来就拒 */
const RESERVED = ["_crm/"];

export interface TemplateFileIn {
  path?: unknown;
  content_b64?: unknown;
  /**
   * 这个文件的字节已经先 PUT 到暂存区了（`PUT /api/site/staging?upload=&path=`）。
   *
   * 为什么分开传：图片是**流**，不是 base64 字符串。一个 32 MB 的站点包全塞进
   * publish 的 JSON 里，编码开销和"整包重传"都不划算；逐张 PUT 还能只重试失败
   * 的那一张。`staged: true` 时忽略 `content_b64`。
   */
  staged?: unknown;
}

export interface TemplateManifest {
  package?: unknown;
  engine?: unknown;
  contract?: unknown;
  preview?: { output_sha256?: unknown } | null;
  signoff?: { by?: unknown; at?: unknown } | null;
  files?: { path?: unknown; sha256?: unknown; bytes?: unknown }[] | null;
}

export interface TemplateInput {
  manifest?: TemplateManifest | null;
  files?: TemplateFileIn[] | null;
  /** 暂存区批次（`staged: true` 的文件从这里取字节） */
  uploadId?: string;
}

export interface TemplateIngestOk {
  ok: true;
  /** 模板指纹（内容寻址）；`tpl/<hex>/files/` */
  sha: string;
  files: number;
  bytes: number;
}

export interface TemplateIngestErr {
  ok: false;
  status: number;
  code: string;
  message: string;
  issues?: string[];
}

export type TemplateIngestResult = TemplateIngestOk | TemplateIngestErr;

const fail = (
  status: number,
  code: string,
  message: string,
  issues?: string[],
): TemplateIngestErr => ({ ok: false, status, code, message, ...(issues ? { issues } : {}) });

const b64ToBytes = (text: string): Uint8Array => {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 渲染后输出的指纹（契约 §5.1）：**只算 `.html` 页面**。
 *
 * CSS/JS/图片不算：它们不经渲染，算进去只是把同样的信息抄一遍。
 * `config.js` 与 `_crm/*` 也不算：一个在发布时被写死 CRM 地址，一个每次发布重新注入，
 * 算进去会让"同一版模板"的 sha 跟着部署地址变。
 */
export async function outputShaOf(
  files: { path: string; text: string }[],
  scope: Record<string, unknown>,
): Promise<{ sha: string; missing: string[] }> {
  const missing = new Set<string>();
  const entries: { path: string; sha256: string; bytes: number }[] = [];
  for (const file of files) {
    if (!/\.html?$/i.test(file.path)) continue;
    const rendered = renderTemplate(file.text, scope);
    for (const m of rendered.missing) missing.add(m);
    const bytes = enc.encode(rendered.html);
    entries.push({ path: file.path, sha256: await sha256Hex(bytes), bytes: bytes.byteLength });
  }
  const lines = entries
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((e) => `${e.path}\u0000${e.sha256}\u0000${e.bytes}`)
    .join("\n");
  return { sha: `sha256:${await sha256Hex(enc.encode(lines))}`, missing: [...missing] };
}

export async function ingestTemplate(
  env: Env,
  tenantId: string,
  input: TemplateInput,
  /** 这次发布用的设置（校验/渲染都按它）；HTTP 路由强制，内部调用缺省用起始设置 */
  settings?: DraftSettings,
): Promise<TemplateIngestResult> {
  const manifest = input.manifest ?? null;
  if (!manifest || typeof manifest !== "object") {
    return fail(400, "site_manifest_invalid", "缺少 manifest");
  }
  const list = Array.isArray(input.files) ? input.files : [];
  if (list.length === 0) return fail(400, "site_manifest_invalid", "files 为空");

  // ── 1) 形状：包格式 / 引擎 / 契约 ─────────────────────────────────────
  if (Number(manifest.package) !== 1) {
    return fail(400, "site_manifest_invalid", "package 必须是 1");
  }
  const engine = String(manifest.engine ?? "");
  if (engine !== ENGINE_ID) {
    return fail(
      409,
      "site_engine_changed",
      `引擎在预览后变过：模板 ${engine || "(空)"}，本 CRM ${ENGINE_ID}；刷新预览再发布`,
    );
  }
  if (Number(manifest.contract) !== SITE_CONTRACT) {
    return fail(
      422,
      "site_contract_unsupported",
      `数据契约不一致：模板 ${String(manifest.contract ?? "")}，本 CRM ${SITE_CONTRACT}`,
    );
  }
  const signoffBy = String(manifest.signoff?.by ?? "").trim();
  if (!signoffBy) return fail(422, "site_signoff_missing", "缺租户签收（manifest.signoff.by）");
  const claimedOutput = String(manifest.preview?.output_sha256 ?? "").trim();
  if (!/^sha256:[0-9a-f]{64}$/i.test(claimedOutput)) {
    return fail(422, "site_manifest_invalid", "manifest.preview.output_sha256 缺失或格式不对");
  }

  // ── 2) 文件：路径、保留前缀、体积 ────────────────────────────────────
  const files: TemplateFileInput[] = [];
  const texts = new Map<string, string>();
  const actual = new Map<string, { sha256: string; bytes: number }>();
  let total = 0;

  for (const item of list) {
    const path = String(item?.path ?? "");
    const b64 = String(item?.content_b64 ?? "");
    const staged = item?.staged === true;
    if (!path || (!b64 && !staged)) {
      return fail(400, "site_manifest_invalid", `每个文件都要 path 与 content_b64（或 staged）：${path || "(空)"}`);
    }
    if (RESERVED.some((prefix) => path.startsWith(prefix))) {
      return fail(400, "site_path_rejected", `${path} 是平台保留路径（/_crm/*）`);
    }
    const problem = checkTemplatePath(path);
    if (problem) return fail(400, "site_path_rejected", problem);

    let bytes: Uint8Array;
    if (staged) {
      // 字节在暂存区：studio 逐张 PUT 上来的，这里读一次就够（后面按 sha 入库）
      const key = input.uploadId ? stagingKey(tenantId, input.uploadId, path) : "";
      const obj = key ? await env.SITES?.get(key) : null;
      if (!obj) {
        return fail(422, "site_staged_missing", `${path} 的暂存字节找不到（重新上传再发布一次）`);
      }
      bytes = new Uint8Array(await obj.arrayBuffer());
    } else {
      try {
        bytes = b64ToBytes(b64);
      } catch {
        return fail(400, "site_manifest_invalid", `${path} 的 content_b64 不是合法 base64`);
      }
    }
    if (bytes.byteLength > SITE_LIMITS.fileBytes) {
      return fail(413, "site_bundle_too_large", `${path} 超过单文件上限 ${SITE_LIMITS.fileBytes} 字节`);
    }
    total += bytes.byteLength;
    if (total > SITE_LIMITS.totalBytes) {
      return fail(413, "site_bundle_too_large", `整包超过上限 ${SITE_LIMITS.totalBytes} 字节`);
    }
    if (actual.has(path)) return fail(400, "site_manifest_invalid", `重复路径：${path}`);

    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) return fail(400, "site_path_rejected", `不允许的文件类型：${path}`);

    actual.set(path, { sha256: await sha256Hex(bytes), bytes: bytes.byteLength });
    files.push({ path, body: bytes });
    texts.set(path, new TextDecoder().decode(bytes));
  }

  if (!actual.has("index.html")) {
    return fail(422, "site_gate_hard_failed", "模板没有 index.html", ["根路径无处可服务"]);
  }

  // ── 3) 摘要：manifest 说的必须与实际字节一致（整包拒，不留半份）────────
  const declared = Array.isArray(manifest.files) ? manifest.files : [];
  if (declared.length !== files.length) {
    return fail(400, "site_manifest_invalid", `manifest.files 有 ${declared.length} 个，实际 ${files.length} 个`);
  }
  for (const entry of declared) {
    const path = String(entry?.path ?? "");
    const got = actual.get(path);
    if (!got) return fail(400, "site_hash_mismatch", `manifest 里有 ${path}，但没交这份文件`);
    if (String(entry?.sha256 ?? "").toLowerCase() !== got.sha256) {
      return fail(400, "site_hash_mismatch", `${path} 的 sha256 与内容不符`);
    }
    if (Number(entry?.bytes ?? -1) !== got.bytes) {
      return fail(400, "site_hash_mismatch", `${path} 的 bytes 与内容不符`);
    }
  }

  // ── 4) 渲染：H1（未知路径）+ 预览与真实数据是否同一页（§5.1）──────────
  const scope = buildScope(
    settings ?? { values: STARTER_SETTINGS, collections: EMPTY_COLLECTIONS },
    "我的站点",
  );
  /**
   * 平台检查：**与 studio `check_draft` 同一份实现**（`check.generated.mjs`）。
   * 发布是最后一道，所以 hard 项在这里也必须拦；`check_id` 用于排障对账。
   */
  const textFiles: Record<string, string> = {};
  const checkBlobs: { path: string; bytes: number }[] = [];
  for (const [path, text] of texts) {
    const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
    if (TEXT_EXT.has(ext)) textFiles[path] = text;
    else checkBlobs.push({ path, bytes: actual.get(path)?.bytes ?? 0 });
  }
  const checked = runChecks(
    {
      files: textFiles,
      blobs: checkBlobs,
      caps: siteCapabilities() as never,
      limits: SITE_LIMITS,
      scope,
    },
    renderTemplate,
  );
  const hard = checked.issues.filter((issue) => issue.severity === "hard");
  if (hard.length > 0) {
    return fail(
      422,
      "site_gate_hard_failed",
      `模板没有通过平台检查（${CHECK_ID}）`,
      hard.map((issue) => issue.message),
    );
  }

  const output = await outputShaOf(
    [...texts.entries()].map(([path, text]) => ({ path, text })),
    scope,
  );
  if (output.missing.length > 0) {
    return fail(422, "site_gate_hard_failed", "模板用了当前数据里没有的字段", [
      `未声明的路径：${output.missing.join("、")}`,
      "字段清单在 GET /api/site/meta 的 capabilities 里；不能用模板自带的值补齐",
    ]);
  }
  if (output.sha !== claimedOutput.toLowerCase()) {
    return fail(
      422,
      "site_preview_mismatch",
      "你签收的那一版与当前数据渲染出来的不是同一页",
      [`你看到的：${claimedOutput}`, `现在渲染：${output.sha}`, "数据改动过就重新预览再发布"],
    );
  }

  // ── 5) 入库：内容寻址（同内容只存一份），**不记账、不分配版本** ──────────
  const stored = await storeTemplate(env, files);
  if (!stored.ok) {
    return fail(400, stored.code, stored.message);
  }

  return {
    ok: true,
    sha: stored.sha,
    files: stored.entries.length,
    bytes: stored.totalBytes,
  };
}
