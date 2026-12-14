/**
 * 站点 API v2：**最终 output + 源包归档**。
 *
 * 边界：
 *   · studio 渲染；CRM 不 render、不执行 renderer/check/SDK；
 *   · CRM 保存发布版本：源包归档（`src/<source_sha>/package.json` + `pkg-assets`）
 *     与最终静态输出（`art/<output_sha>/`）；
 *   · 发布记录只认 source_sha/output_sha/settings_sha + manifest；
 *   · 所有发布版本归 CRM；studio 草稿是临时状态。
 *
 * 版本权威（只读，不在本文件里另造版本）：
 *   · template_standard：docs `site-template.md` 的标准；代码常量 `SITE_TEMPLATE_STANDARD`
 *   · sdk_version：`SDK_VERSION`（`src/site/sdk.ts`）
 *   · crm_api_version：CRM `/api/app/v1` 的路径版本，当前 `1`
 *   · source_sha/output_sha：canonical 文件/设置哈希
 */
import { SDK_JS, SDK_VERSION } from "./sdk";
import { RETURN_HTML } from "./sdk";
import {
  EMPTY_COLLECTIONS,
  STARTER_SETTINGS,
  canonicalJson,
  settingsShaOf,
  type DraftSettings,
} from "./settings";
import { sampleDataOf, sampleRawOf } from "./sample";
import { checkTemplatePath, contentTypeOfPath, defaultTemplateFiles, isTextPath } from "./template-store";
import { SITE_LIMITS } from "./limits";
import { readPointer, switchPointer } from "./publish";

import type { Env } from "../env";

/** 模板标准版本：权威源是 docs `standards/site-template.md` 的 `Standard`。 */
export const SITE_TEMPLATE_STANDARD = "2.5";
/** CRM 业务 API 版本：权威源是 `/api/app/v1`。 */
export const CRM_API_VERSION = 1;

export type PackageFileKind = "content" | "platform" | "asset";

export interface PackageFileRef {
  path: string;
  sha256: string;
  bytes: number;
  kind: PackageFileKind;
}

export interface SourceManifest {
  template_standard: string;
  sdk_version: string;
  crm_api_version: number;
  source_sha: string;
  settings_sha: string;
  files: PackageFileRef[];
}

export interface SourcePackage {
  manifest: SourceManifest;
  settings: DraftSettings;
}

export interface StarterPackage extends SourcePackage {
  /** 预览样本；不属于源包身份，不参与 source_sha */
  sample: ReturnType<typeof sampleRawOf>;
}

interface FileBytes {
  path: string;
  bytes: Uint8Array;
  kind: PackageFileKind;
}

const enc = new TextEncoder();
const ASSET_PREFIX = "pkg-assets/";
const SOURCE_PREFIX = "src/";
const ART_PREFIX = "art/";

function b64ToBytes(text: string): Uint8Array {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function shaOf(bytes: Uint8Array): Promise<string> {
  return `sha256:${await sha256Hex(bytes)}`;
}

function sortedRefs(files: PackageFileRef[]): PackageFileRef[] {
  return [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** 源包身份：文件索引 + settings + 三个版本。studio 必须用同一算法。 */
export async function sourceShaOf(
  files: PackageFileRef[],
  settings: DraftSettings,
  versions: { template_standard: string; sdk_version: string; crm_api_version: number },
): Promise<string> {
  const canonical = canonicalJson({
    template_standard: versions.template_standard,
    sdk_version: versions.sdk_version,
    crm_api_version: versions.crm_api_version,
    files: sortedRefs(files).map((f) => ({
      path: f.path,
      sha256: f.sha256,
      bytes: f.bytes,
      kind: f.kind,
    })),
    settings,
  });
  return shaOf(enc.encode(canonical));
}

/** 输出身份：最终静态文件列表的 canonical hash。studio 必须用同一算法。 */
export async function outputShaOf(files: PackageFileRef[]): Promise<string> {
  const canonical = canonicalJson(
    sortedRefs(files).map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
  );
  return shaOf(enc.encode(canonical));
}

function kindOf(path: string, text: boolean): PackageFileKind {
  if (path.startsWith("_crm/")) return "platform";
  if (!text || path.startsWith("assets/")) return "asset";
  return "content";
}

function fileRef(path: string, bytes: Uint8Array, kind: PackageFileKind, sha256: string): PackageFileRef {
  return { path, sha256, bytes: bytes.byteLength, kind };
}

async function putAsset(env: Env, bytes: Uint8Array, contentType: string): Promise<string> {
  if (!env.SITES) throw new Error("r2_not_configured");
  const sha = await shaOf(bytes);
  const key = `${ASSET_PREFIX}${sha.replace(/^sha256:/, "")}`;
  const head = await env.SITES.head(key);
  if (!head) {
    await env.SITES.put(key, bytes, {
      httpMetadata: { contentType, cacheControl: "public, max-age=300" },
      customMetadata: { sha256: sha },
    });
  }
  return sha;
}

async function getAsset(env: Env, sha: string): Promise<R2ObjectBody | null> {
  if (!env.SITES) return null;
  const hex = sha.replace(/^sha256:/, "");
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  return env.SITES.get(`${ASSET_PREFIX}${hex}`);
}

function textOfBytes(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/** 默认模板 + 平台运行文件 → starter。平台层只有 `_crm/*`，不含 renderer/check。 */
export async function buildStarter(env: Env, crmBase: string): Promise<StarterPackage> {
  if (!env.SITES) throw new Error("r2_not_configured");
  const raw: FileBytes[] = [];
  for (const file of defaultTemplateFiles()) {
    const bytes = typeof file.body === "string" ? enc.encode(file.body) : file.body;
    const text = typeof file.body === "string" || isTextPath(file.path);
    raw.push({ path: file.path, bytes, kind: kindOf(file.path, text) });
  }
  const base = String(crmBase ?? "").trim().replace(/\/+$/, "");
  const platform: Array<[string, string]> = [
    ["_crm/config.js", `window.CRM_API_BASE = ${JSON.stringify(base)};\n`],
    ["_crm/sdk.js", SDK_JS],
    ["_crm/return.html", RETURN_HTML],
  ];
  for (const [path, text] of platform) {
    raw.push({ path, bytes: enc.encode(text), kind: "platform" });
  }

  const refs: PackageFileRef[] = [];
  for (const file of raw) {
    const sha = await putAsset(env, file.bytes, contentTypeOfPath(file.path));
    refs.push(fileRef(file.path, file.bytes, file.kind, sha));
  }
  refs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const settings: DraftSettings = { values: STARTER_SETTINGS, collections: EMPTY_COLLECTIONS };
  const settings_sha = await settingsShaOf(settings);
  const versions = {
    template_standard: SITE_TEMPLATE_STANDARD,
    sdk_version: SDK_VERSION,
    crm_api_version: CRM_API_VERSION,
  };
  const source_sha = await sourceShaOf(refs, settings, versions);
  const sample = sampleDataOf();
  return {
    manifest: { ...versions, source_sha, settings_sha, files: refs },
    settings,
    sample: sampleRawOf(sample),
  };
}

/** 读取源包 JSON（starter 不落库；发布源包落在 src/<source_sha>/package.json）。 */
export async function readSourcePackage(env: Env, sourceSha: string): Promise<SourcePackage | null> {
  if (!env.SITES) return null;
  const key = `${SOURCE_PREFIX}${sourceSha.replace(/^sha256:/, "")}/package.json`;
  const obj = await env.SITES.get(key);
  if (!obj) return null;
  try {
    return (await obj.json()) as SourcePackage;
  } catch {
    return null;
  }
}

export interface UploadFile {
  path: string;
  content_b64?: string;
  staged?: boolean;
}

export interface PublishV2Input {
  idemKey: string;
  source: SourcePackage;
  sourceFiles: UploadFile[];
  files: UploadFile[];
  outputSha: string;
  upload?: string;
  sourceUpload?: string;
  actor?: string | null;
}

export interface PublishV2Result {
  ok: true;
  seq: number;
  sourceSha: string;
  outputSha: string;
  settingsSha: string;
  files: number;
  bytes: number;
  idempotent: boolean;
}

async function readUpload(
  env: Env,
  tenantId: string,
  upload: string | undefined,
  file: UploadFile,
): Promise<Uint8Array | null> {
  if (typeof file.content_b64 === "string") return b64ToBytes(file.content_b64);
  if (file.staged && upload) {
    if (!env.SITES) return null;
    const obj = await env.SITES.get(`staging/${tenantId}/${upload}/${file.path}`);
    if (!obj) return null;
    return new Uint8Array(await obj.arrayBuffer());
  }
  return null;
}

function manifestJson(pkg: SourcePackage): string {
  return JSON.stringify(pkg.manifest);
}

function parseManifest(raw: string): (SourceManifest & { output_sha?: string }) | null {
  try {
    const value = JSON.parse(raw) as SourceManifest & { output_sha?: string };
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function checkPackagePaths(files: Array<{ path: string; bytes: number }>): { code: string; message: string } | null {
  if (files.length === 0) return { code: "site_manifest_invalid", message: "文件为空" };
  if (files.length > SITE_LIMITS.files) {
    return { code: "site_bundle_too_large", message: `文件数 ${files.length} 超过上限 ${SITE_LIMITS.files}` };
  }
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    const bad = checkTemplatePath(file.path);
    if (bad) return { code: "site_path_rejected", message: bad };
    if (seen.has(file.path)) return { code: "site_path_rejected", message: `路径重复：${file.path}` };
    seen.add(file.path);
    if (file.bytes > SITE_LIMITS.fileBytes) {
      return { code: "site_file_too_large", message: `${file.path} 超过 ${SITE_LIMITS.fileBytes} 字节` };
    }
    total += file.bytes;
  }
  if (total > SITE_LIMITS.totalBytes) {
    return { code: "site_bundle_too_large", message: `整包 ${total} 字节超过上限 ${SITE_LIMITS.totalBytes}` };
  }
  return null;
}

export async function publishV2(
  env: Env,
  tenantId: string,
  input: PublishV2Input,
): Promise<PublishV2Result | { ok: false; code: string; message: string }> {
  if (!env.SITES) return { ok: false, code: "r2_not_configured", message: "没有绑定 SITES（R2）" };

  const source = input.source;
  const declared = source.manifest;
  if (!declared || !Array.isArray(declared.files)) {
    return { ok: false, code: "invalid_source", message: "源包 manifest.files 缺失" };
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(declared.source_sha)) {
    return { ok: false, code: "invalid_source", message: "source_sha 非法" };
  }
  if (!Array.isArray(input.sourceFiles) || !Array.isArray(input.files)) {
    return { ok: false, code: "invalid_publish", message: "sourceFiles/files 必须是数组" };
  }
  const sourcePathError = checkPackagePaths(declared.files);
  if (sourcePathError) return { ok: false, ...sourcePathError };

  // 1) 源包：逐个字节校验、落到 pkg-assets，并核对 source_sha。
  const sourceRefs: PackageFileRef[] = [];
  const sourceByPath = new Map(declared.files.map((f) => [f.path, f]));
  for (const upload of input.sourceFiles) {
    const expected = sourceByPath.get(upload.path);
    if (!expected) return { ok: false, code: "source_extra_file", message: `源包多出文件：${upload.path}` };
    const bytes = await readUpload(env, tenantId, input.sourceUpload, upload);
    if (!bytes) return { ok: false, code: "source_file_missing", message: `源包文件读不到：${upload.path}` };
    const sha = await shaOf(bytes);
    if (sha !== expected.sha256 || bytes.byteLength !== expected.bytes) {
      return { ok: false, code: "source_hash_mismatch", message: `源包文件内容不符：${upload.path}` };
    }
    await putAsset(env, bytes, contentTypeOfPath(upload.path));
    sourceRefs.push({ ...expected });
    sourceByPath.delete(upload.path);
  }
  if (sourceByPath.size > 0) {
    return { ok: false, code: "source_file_missing", message: `缺少源包文件：${[...sourceByPath.keys()].join(", ")}` };
  }

  const versions = {
    template_standard: declared.template_standard,
    sdk_version: declared.sdk_version,
    crm_api_version: declared.crm_api_version,
  };
  const actualSourceSha = await sourceShaOf(sourceRefs, source.settings, versions);
  if (actualSourceSha !== declared.source_sha) {
    return { ok: false, code: "source_sha_mismatch", message: "source_sha 与文件/设置不一致" };
  }
  const settingsSha = await settingsShaOf(source.settings);
  if (settingsSha !== declared.settings_sha) {
    return { ok: false, code: "settings_sha_mismatch", message: "settings_sha 与设置不一致" };
  }

  // 2) 输出：逐个字节校验、落到 art/<output_sha>/，并核对 output_sha。
  const outputRefs: PackageFileRef[] = [];
  const outputBytes: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const upload of input.files) {
    const bytes = await readUpload(env, tenantId, input.upload, upload);
    if (!bytes) return { ok: false, code: "output_file_missing", message: `输出文件读不到：${upload.path}` };
    const sha = await shaOf(bytes);
    outputRefs.push({ path: upload.path, sha256: sha, bytes: bytes.byteLength, kind: kindOf(upload.path, true) });
    outputBytes.push({ path: upload.path, bytes });
  }
  const outputPathError = checkPackagePaths(outputRefs);
  if (outputPathError) return { ok: false, ...outputPathError };
  const actualOutputSha = await outputShaOf(outputRefs);
  if (actualOutputSha !== input.outputSha) {
    return { ok: false, code: "output_sha_mismatch", message: "output_sha 与输出文件不一致" };
  }

  // 3) 幂等：只认最新那一版。
  if (input.idemKey) {
    const latest = await env.DB.prepare(
      `SELECT seq, source_sha, output_sha, settings_sha, files, bytes, manifest
         FROM site_releases WHERE tenant_id = ? ORDER BY seq DESC LIMIT 1`,
    )
      .bind(tenantId)
      .first<Record<string, unknown>>();
    if (latest && String(latest.source_sha) === declared.source_sha && String(latest.output_sha) === actualOutputSha) {
      return {
        ok: true,
        seq: Number(latest.seq),
        sourceSha: declared.source_sha,
        outputSha: actualOutputSha,
        settingsSha,
        files: Number(latest.files),
        bytes: Number(latest.bytes),
        idempotent: true,
      };
    }
  }

  const outputPrefix = `${ART_PREFIX}${actualOutputSha.replace(/^sha256:/, "")}/`;
  let outputBytesTotal = 0;
  for (const file of outputBytes) {
    outputBytesTotal += file.bytes.byteLength;
    await env.SITES.put(`${outputPrefix}${file.path}`, file.bytes, {
      httpMetadata: { contentType: contentTypeOfPath(file.path), cacheControl: "public, max-age=300" },
    });
  }

  const sourceKey = `${SOURCE_PREFIX}${declared.source_sha.replace(/^sha256:/, "")}/package.json`;
  await env.SITES.put(sourceKey, JSON.stringify({ manifest: declared, settings: source.settings }, null, 2), {
    httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "no-store" },
    customMetadata: { source_sha: declared.source_sha },
  });

  const maxRow = await env.DB.prepare(
    `SELECT COALESCE(MAX(seq), 0) AS n FROM site_releases WHERE tenant_id = ?`,
  )
    .bind(tenantId)
    .first<{ n: number }>();
  const seq = Number(maxRow?.n ?? 0) + 1;
  const now = new Date().toISOString();
  try {
    await env.DB.prepare(
      `INSERT INTO site_releases
        (tenant_id, seq, source_sha, manifest, template_sha, settings_sha, output_sha, default_template_sha, files, bytes, idem_key, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        tenantId,
        seq,
        declared.source_sha,
        manifestJson(source),
        declared.source_sha,
        settingsSha,
        actualOutputSha,
        declared.template_standard,
        outputRefs.length,
        outputBytesTotal,
        input.idemKey,
        input.actor ?? null,
        now,
      )
      .run();
  } catch {
    return { ok: false, code: "version_conflict", message: "有人同时在发布，请重试" };
  }

  await switchPointer(
    env,
    tenantId,
    { releaseSeq: seq, outputSha: actualOutputSha, renderedAt: now },
    "publish",
    input.actor ?? null,
  );

  return {
    ok: true,
    seq,
    sourceSha: declared.source_sha,
    outputSha: actualOutputSha,
    settingsSha,
    files: outputRefs.length,
    bytes: outputBytesTotal,
    idempotent: false,
  };
}

export interface ReleaseView {
  seq: number;
  source_sha: string;
  output_sha: string;
  settings_sha: string;
  template_standard: string;
  sdk_version: string;
  crm_api_version: number;
  files: number;
  bytes: number;
  created_by: string | null;
  created_at: string;
}

export async function listReleases(env: Env, tenantId: string): Promise<ReleaseView[]> {
  const rows = await env.DB.prepare(
    `SELECT seq, source_sha, manifest, settings_sha, output_sha, files, bytes, created_by, created_at
       FROM site_releases WHERE tenant_id = ? ORDER BY seq DESC LIMIT 200`,
  )
    .bind(tenantId)
    .all<Record<string, unknown>>();
  const out: ReleaseView[] = [];
  for (const row of rows.results ?? []) {
    const manifest = parseManifest(String(row.manifest ?? ""));
    if (!manifest) continue;
    out.push({
      seq: Number(row.seq),
      source_sha: String(row.source_sha ?? ""),
      output_sha: String(row.output_sha ?? ""),
      settings_sha: String(row.settings_sha ?? ""),
      template_standard: manifest.template_standard,
      sdk_version: manifest.sdk_version,
      crm_api_version: manifest.crm_api_version,
      files: Number(row.files ?? 0),
      bytes: Number(row.bytes ?? 0),
      created_by: row.created_by ? String(row.created_by) : null,
      created_at: String(row.created_at ?? ""),
    });
  }
  return out;
}

export async function releaseOf(env: Env, tenantId: string, seq: number): Promise<ReleaseView | null> {
  const row = await env.DB.prepare(
    `SELECT seq, source_sha, manifest, settings_sha, output_sha, files, bytes, created_by, created_at
       FROM site_releases WHERE tenant_id = ? AND seq = ? LIMIT 1`,
  )
    .bind(tenantId, seq)
    .first<Record<string, unknown>>();
  if (!row) return null;
  const manifest = parseManifest(String(row.manifest ?? ""));
  if (!manifest) return null;
  return {
    seq: Number(row.seq),
    source_sha: String(row.source_sha ?? ""),
    output_sha: String(row.output_sha ?? ""),
    settings_sha: String(row.settings_sha ?? ""),
    template_standard: manifest.template_standard,
    sdk_version: manifest.sdk_version,
    crm_api_version: manifest.crm_api_version,
    files: Number(row.files ?? 0),
    bytes: Number(row.bytes ?? 0),
    created_by: row.created_by ? String(row.created_by) : null,
    created_at: String(row.created_at ?? ""),
  };
}

export async function sourceOfRelease(
  env: Env,
  tenantId: string,
  seq: number,
): Promise<SourcePackage | null> {
  const release = await releaseOf(env, tenantId, seq);
  if (!release) return null;
  return readSourcePackage(env, release.source_sha);
}

export async function packageAsset(env: Env, sha: string): Promise<R2ObjectBody | null> {
  return getAsset(env, sha);
}

export function releasePointerOf(env: Env, tenantId: string) {
  return readPointer(env, tenantId);
}

export async function rollbackV2(
  env: Env,
  tenantId: string,
  seq: number,
  actor: string | null,
): Promise<ReleaseView | null> {
  const release = await releaseOf(env, tenantId, seq);
  if (!release) return null;
  await switchPointer(
    env,
    tenantId,
    { releaseSeq: release.seq, outputSha: release.output_sha, renderedAt: new Date().toISOString() },
    "rollback",
    actor,
  );
  return release;
}
