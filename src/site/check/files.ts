/**
 * 站点 = 一组文件。
 *
 * 这个模块只回答"文件集合法吗"，不关心谁在编辑、存在哪。
 * - 路径规则：相对、深度受限、后缀白名单、不得占用 `_crm/`
 * - 体积规则：单文件 / 总量 / 文件数
 *
 * 为什么 `_crm/` 在这里就拦：那一整个目录由宿主注入（config / api / brand），
 * 输出里出现同名文件就等于让 AI 改登录与结算逻辑（见 site-runtime.md §3.1）。
 */

export interface Limits {
  fileBytes: number;
  totalBytes: number;
  files: number;
}

export const FALLBACK_LIMITS: Limits = {
  fileBytes: 2 * 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
  files: 200,
};

/** 目录层级上限（与 studio 的写文件规则一致） */
const MAX_DEPTH = 3;

export interface SiteFile {
  path: string;
  content: string;
}

export interface StoredFile extends SiteFile {
  bytes: number;
  sha256: string;
}

/** 允许 AI 写的文本后缀。二进制素材（png/woff2…）走单独的资产通道，不在这里。 */
export const TEXT_EXT = new Set([
  '.html',
  '.css',
  '.js',
  '.json',
  '.svg',
  '.txt',
  '.xml',
  '.webmanifest',
]);

/** 平台注入区：输出不得包含，任何写入尝试都拒绝 */
export const RESERVED_PREFIX = '_crm/';

export type PathResult = { ok: true; path: string } | { ok: false; error: string };

/** 归一化并校验一个相对路径。成功返回可直接入库的 path。 */
export function normalizePath(raw: string): PathResult {
  const original = raw;
  let p = raw.trim().replace(/\\/g, '/');
  if (!p) return { ok: false, error: '路径为空' };
  if (p.startsWith('/')) return { ok: false, error: `${original}：必须是相对路径（不要以 / 开头）` };
  if (/^[a-z]+:/i.test(p)) return { ok: false, error: `${original}：不允许带 scheme` };
  if (/[\u0000-\u001f]/.test(p)) return { ok: false, error: `${original}：包含控制字符` };
  while (p.startsWith('./')) p = p.slice(2);
  const segs = p.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) {
    return { ok: false, error: `${original}：不允许空段、. 或 ..` };
  }
  if (segs.length > MAX_DEPTH) {
    return { ok: false, error: `${original}：目录层数超过 ${MAX_DEPTH}` };
  }
  p = segs.join('/');
  if (p.startsWith(RESERVED_PREFIX)) {
    return { ok: false, error: `${original}：${RESERVED_PREFIX} 由平台注入，输出不得包含` };
  }
  const dot = p.lastIndexOf('.');
  if (dot <= 0) return { ok: false, error: `${original}：缺少后缀名` };
  const ext = p.slice(dot).toLowerCase();
  if (!TEXT_EXT.has(ext)) {
    return { ok: false, error: `${original}：后缀 ${ext} 不在白名单（${[...TEXT_EXT].join(' ')}）` };
  }
  return { ok: true, path: p };
}

/** 把字节数说成人话（错误文案里要用） */
export function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function toStoredFiles(files: SiteFile[]): Promise<StoredFile[]> {
  const out: StoredFile[] = [];
  for (const f of files) {
    const bytes = new TextEncoder().encode(f.content).byteLength;
    out.push({ ...f, bytes, sha256: await sha256Hex(f.content) });
  }
  return out;
}

/**
 * 校验整个文件集。返回**能直接给模型看**的中文问题清单（空数组 = 通过）。
 * 这是 L0 静态闸门的第一步；发布前由 CRM 再跑一遍（不得只信 studio）。
 */
/**
 * @param limits 一版输出的上限（**由调用方从 CRM 的 `meta.limits` 取**；缺省用兜底值）
 * @param blobs 草稿里的字节文件（图片 / 字体）。**必须带体积**：整版字节 = 文本 + 素材，
 *   只数文本会让"图多的站"在 studio 通过、到 CRM 才被打回
 */
export function checkFiles(
  files: SiteFile[],
  limits: Limits = FALLBACK_LIMITS,
  blobs: readonly { path: string; bytes: number }[] = [],
): string[] {
  const issues: string[] = [];
  if (files.length + blobs.length === 0) issues.push('站点里没有任何文件');
  if (files.length + blobs.length > limits.files) {
    issues.push(`文件数 ${files.length + blobs.length} 超过上限 ${limits.files}`);
  }

  const seen = new Set<string>();
  let total = 0;
  for (const f of files) {
    const r = normalizePath(f.path);
    if (!r.ok) {
      issues.push(r.error);
      continue;
    }
    if (seen.has(r.path)) issues.push(`重复的路径：${r.path}`);
    seen.add(r.path);

    const bytes = new TextEncoder().encode(f.content).byteLength;
    if (bytes > limits.fileBytes) {
      issues.push(`${r.path} 有 ${humanBytes(bytes)}，超过单文件上限 ${humanBytes(limits.fileBytes)}`);
    }
    total += bytes;
  }
  for (const blob of blobs) {
    if (blob.bytes > limits.fileBytes) {
      issues.push(`${blob.path} 有 ${humanBytes(blob.bytes)}，超过单文件上限 ${humanBytes(limits.fileBytes)}`);
    }
    total += blob.bytes;
  }
  if (total > limits.totalBytes) {
    issues.push(`站点总量 ${humanBytes(total)}，超过上限 ${humanBytes(limits.totalBytes)}`);
  }
  return issues;
}

/** 站内死链：链接指向的本地路径必须真的在文件集里（site-runtime.md §3.4） */
/**
 * 把页面里的引用解析成文件集里的路径。
 *
 * 三条规则，都是踩过坑补的：
 *
 *   1. **`/_crm/*` 不是站内文件**：它是平台注入区（契约 `clients.md` §3.1 要求模板
 *      固定引 `/_crm/config.js` + `/_crm/sdk.js`）。把它当死链，等于把**按契约写**
 *      的模板判死。
 *   2. **相对路径相对文档所在目录**：`legal/terms.html` 里的 `href="../pricing.html"`
 *      解析成 `pricing.html`，`href="privacy.html"` 解析成 `legal/privacy.html`。
 *      按根目录解析会把子目录里的每个相对链接都判成死链。
 *   3. **越界（`../../x`）不算站内引用**：既不是本文件的错，也不该去猜。
 */
export function resolveRef(fromPath: string, href: string): string | null {
  const clean = href.split('#')[0]!.split('?')[0]!.trim();
  if (!clean) return null;

  const isAbsolute = clean.startsWith('/');
  if (isAbsolute && clean.startsWith('/_crm/')) return null;
  if (!isAbsolute && clean.startsWith('_crm/')) return null;

  const segments = isAbsolute
    ? clean.slice(1).split('/')
    : [
        ...(fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')).split('/') : []),
        ...clean.split('/'),
      ];

  const out: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (out.length === 0) return null; // 越出站点根：不是站内引用
      out.pop();
      continue;
    }
    out.push(segment);
  }
  return out.length > 0 ? out.join('/') : null;
}

export function checkLocalLinks(files: SiteFile[], extraPaths: Iterable<string> = []): string[] {
  const paths = new Set(files.map((f) => normalizePath(f.path)).filter((r): r is { ok: true; path: string } => r.ok).map((r) => r.path));
  /**
   * `extraPaths` = **素材指针的路径**（字节在 CRM，草稿里没有这些文件）。
   * 不传它们的话，`<img src="assets/logo.png">` 会被当成"不存在的文件" —— 那是在
   * 冤枉租户（他确实传了，只不过字节不在这儿，见契约 `site-assets.md` §1）。
   *
   * 这里**不能**用 `normalizePath()`：它守的是"草稿里能存什么"（文本白名单），
   * 而 png/webp 本来就不该进草稿。素材路径的合法性由 CRM 上传时校验（MIME 与
   * 后缀对得上），这里只做防越界的轻量归一。
   */
  for (const extra of extraPaths) {
    const p = String(extra).trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!p || p.startsWith('/') || p.startsWith('..')) continue;
    if (p.split('/').some((s) => s === '' || s === '.' || s === '..')) continue;
    paths.add(p);
  }
  const issues: string[] = [];
  // href/src 里以 / 开头或 ./ 开头、或以这些扩展名结尾的都算站内引用。
  // 图片与字体必须在内：少了它们，`<img src="assets/logo.png">` 写错路径会一路
  // 绿到发布，租户看到的是一张裂图。
  const attr = /(?:href|src)="([^"]+)"/g;
  const FILE_EXT = /\.(html|css|js|mjs|svg|json|webmanifest|xml|txt|png|jpe?g|webp|gif|avif|ico|bmp|woff2?|ttf|otf)([?#]|$)/i;
  for (const f of files) {
    if (!f.path.toLowerCase().endsWith('.html')) continue;
    for (const m of f.content.matchAll(attr)) {
      const url = m[1] ?? '';
      if (!url || url.startsWith('#') || url.startsWith('http') || url.startsWith('mailto:') || url.startsWith('data:')) continue;
      if (!FILE_EXT.test(url)) continue;
      const rel = resolveRef(f.path, url);
      if (rel === null) continue; // 平台注入区 / 越界 / 空引用
      if (!paths.has(rel)) issues.push(`${f.path} 里的链接指向不存在的文件：${url}`);
    }
  }
  // CSS 里的 url(...) 同理（背景图、字体）
  const cssUrl = /url\(\s*['"]?([^'")]+?)['"]?\s*\)/gi;
  for (const f of files) {
    if (!f.path.toLowerCase().endsWith('.css')) continue;
    for (const m of f.content.matchAll(cssUrl)) {
      const url = (m[1] ?? '').trim();
      if (!url || url.startsWith('http') || url.startsWith('data:') || url.startsWith('//')) continue;
      if (!FILE_EXT.test(url)) continue;
      const rel = resolveRef(f.path, url);
      if (rel === null) continue;
      if (!paths.has(rel)) issues.push(`${f.path} 里的图片/字体指向不存在的文件：${url}`);
    }
  }
  return issues;
}
