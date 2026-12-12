/**
 * `GET /api/site/template` —— 返回一份**模板**（契约 `site-studio.md` §1/§3）。
 *
 * studio 的 DO 是可弃的：租户从 CRM 进来、DO 是空的时，按这张表决定给他哪一份模板：
 *
 * | 场景 | 来源 |
 * |---|---|
 * | 发布过 | **最近一次发布记录的 `template_sha`** |
 * | 从没发布过（新租户，或只在 studio 里改过还没发） | **当前部署的默认模板** |
 *
 * 两条硬规则：
 *
 *   1. **取不到就报错，绝不降级。** 内容缺失 / R2 不可用时返回 `null`，调用方回
 *      404，studio 必须**挡住**（不建草稿、不建空站）。给一个空站或换一份骨架，
 *      租户看起来都是"我的网站没了"。
 *   2. **对齐只看 sha。** 版本号是发布记录的事；这里给的是模板内容。
 *
 * 返回值里没有 `template_version` —— 模板本身没有版本，版本只在发布记录。
 */

import { ENGINE_ID } from "./engine.generated";
import { SITE_CONTRACT } from "./meta";
import { latestRelease } from "./publish";
import {
  EMPTY_COLLECTIONS,
  STARTER_SETTINGS,
  readSettingsSnapshot,
  settingsShaOf,
} from "./settings";
import {
  defaultTemplateFiles,
  defaultTemplateSha,
  describeFiles,
  readTemplate,
  templateSha,
} from "./template-store";

import type { DraftSettings } from "./settings";
import type { Env } from "../env";

export interface TemplateFileOut {
  path: string;
  sha256: string;
  bytes: number;
  /** base64（二进制安全；文本自己解码） */
  content_b64: string;
}

/** `release` = 某次发布保存的模板快照；`default` = 部署自带的默认模板 */
export type TemplateFrom = "release" | "default";

export interface TemplateOut {
  from: TemplateFrom;
  /** `from === "release"` 时是哪一次发布；`default` 为 null */
  seq: number | null;
  /** `sha256:<hex>` —— 模板文件集的内容地址，对齐只看这个 */
  sha: string;
  engine: string;
  contract: number;
  /**
   * 全部文件（文本 + 图片），`content_b64` 是字节。
   *
   * 2026-11-13 起不再有 `assets` 映射：图片就是文件，重建草稿时按路径写回去即可，
   * 不需要"把指针还原"这一步。
   */
  files: TemplateFileOut[];
  /**
   * 这一份基点的设置（release = 该版快照；default = 起始设置）。
   *
   * 草稿的"起点"现在包含模板 **和** 设置：重置/从某版恢复时，两者一起恢复。
   */
  settings: DraftSettings;
  /** 设置快照的内容指纹（`sha256:<hex>`） */
  settings_sha: string;
}

export interface TemplateQuery {
  /** 缺省 = 有发布取发布，否则默认模板 */
  from?: TemplateFrom;
}

const b64 = (bytes: Uint8Array): string => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};

const toBytes = (body: Uint8Array | string): Uint8Array =>
  typeof body === "string" ? new TextEncoder().encode(body) : body;

/** 把一组 `{path, bytes}` 打包成对外形状，并用**发布时同一个算法**算 sha */
async function pack(
  from: TemplateFrom,
  seq: number | null,
  raw: { path: string; body: ArrayBuffer }[],
  settings: DraftSettings,
  settingsSha: string,
): Promise<TemplateOut | null> {
  if (raw.length === 0) return null;
  const files = raw.map((f) => ({ path: f.path, body: new Uint8Array(f.body) }));
  const described = await describeFiles(files);
  // 路径不安全 / 超限：**不返回半个包**，让调用方看到"没有模板"而不是一个坏包
  if (!described.ok) return null;

  const sha = await templateSha(described.entries);
  const byPath = new Map(files.map((f) => [f.path, f.body]));
  const out: TemplateFileOut[] = described.entries.map((entry) => ({
    path: entry.path,
    sha256: entry.sha256,
    bytes: entry.bytes,
    content_b64: b64(byPath.get(entry.path) ?? new Uint8Array(0)),
  }));

  return {
    from,
    seq,
    sha,
    engine: ENGINE_ID,
    contract: SITE_CONTRACT,
    files: out,
    settings,
    settings_sha: settingsSha,
  };
}

/** 默认模板（部署自带的 `site-template/`）；无发布可用时用 */
async function defaultTemplate(): Promise<TemplateOut | null> {
  const raw = defaultTemplateFiles().map((f) => {
    const bytes = toBytes(f.body);
    return { path: f.path, body: bytes.buffer.slice(0) as ArrayBuffer };
  });
  const settings: DraftSettings = { values: STARTER_SETTINGS, collections: EMPTY_COLLECTIONS };
  const packed = await pack("default", null, raw, settings, await settingsShaOf(settings));
  if (!packed) return null;
  return { ...packed, sha: await defaultTemplateSha() };
}

/** 某次发布的模板快照；内容读不到就返回 null（不退回默认模板） */
async function releaseTemplate(
  env: Env,
  tenantId: string,
  templateSha: string,
  seq: number,
  settingsSha: string,
): Promise<TemplateOut | null> {
  const raw = await readTemplate(env, templateSha);
  if (raw.length === 0) return null;
  if (!settingsSha) return null;
  const settings = await readSettingsSnapshot(env, tenantId, settingsSha);
  // 发布记录必须有设置快照；缺了就是存储坏了，不猜一个起点
  if (!settings) return null;
  const digest = settingsSha;
  const packed = await pack("release", seq, raw, settings, digest);
  if (!packed) return null;
  // 用**库里记的** sha，而不是重算的：内容寻址意味着两者必须相等，不相等就是
  // 存储坏了（这时宁可暴露出来，也不要悄悄用另一个值）
  return { ...packed, sha: templateSha };
}

/**
 * 取一份模板。返回 `null` ⇒ 调用方回 `404`，studio 必须挡住、不许自己造一份。
 *
 * `from` 缺省 = 有发布取最近一次，否则默认模板；显式 `release` 没有发布 ⇒ null。
 */
export async function templateOf(
  env: Env,
  tenantId: string,
  query: TemplateQuery = {},
): Promise<TemplateOut | null> {
  if (query.from === "default") return defaultTemplate();

  const latest = await latestRelease(env, tenantId);
  if (latest) return releaseTemplate(env, tenantId, latest.templateSha, latest.seq, latest.settingsSha);
  // 显式要 release 却没有发布：明确失败，不退回默认模板
  if (query.from === "release") return null;
  return defaultTemplate();
}
