/**
 * L0 静态闸门：毫秒级、零外部依赖，所以**每一步都能跑**。
 *
 * 它只判技术有效性，不评设计好坏（那是租户的事）。
 * `hard` = 发布时必须拦；`soft` = 只提示。
 *
 * 这里的检查是**四道闸门里的第一道**；L1 渲染检查要在页面外跑（Browser Run），
 * 因为被检查的页面里有 AI 写的 JS，检查脚本不能和被测物同域。
 */

import { checkSyntax } from './syntax';
import { FALLBACK_LIMITS, checkFiles, checkLocalLinks, normalizePath, type Limits } from './files';

import type { L0Issue, L0Result } from './types';

/** 去掉标签，只留文本节点（含 title 与属性外的文字）。script/style 整段丢掉。 */
export function textNodes(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
}

const CURRENCY = /[¥$€£]\s*\d/;
const QUOTA = /\d+\s*(GB|TB|GiB|gb|tb|gib)\b/;
const SCRIPT_TAG = /<script\b[^>]*>/gi;
/** 数据块（JSON-LD / JSON）：不执行代码，CSP 也不拦，不算"内联脚本" */
const DATA_SCRIPT_TYPE = /\btype\s*=\s*["']application\/(?:ld\+)?json["']/i;

/**
 * 哪些 `<script>` 是**内联可执行脚本**：没有 `src`、且不是 JSON 数据块。
 *
 * 为什么把 JSON-LD 排除在外：`<script type="application/ld+json">` 是结构化数据，
 * 浏览器不执行它，CSP 的 `script-src` 也不约束它 —— 禁掉等于顺手禁了合法的 SEO 手段。
 */
export function inlineScripts(content: string): string[] {
  const tags = content.match(SCRIPT_TAG) ?? [];
  return tags.filter((tag) => !/\bsrc\s*=/i.test(tag) && !DATA_SCRIPT_TYPE.test(tag));
}

/**
 * 内联 `data:` 的上限。超过它就等于把图片塞进 HTML：产物体积、缓存、审核都遭殃，
 * 而且租户以为"我传了图"，实际没有一张可复用的素材。
 */
const DATA_URI_MAX = 2 * 1024;

/**
 * @param blobs 草稿里**字节文件**（图片 / 字体）的路径 + 体积。
 *
 * 它们不在 `files` 里（那是文本），但 `assets/logo.png` 必须算"存在" —— 否则
 * `<img src="assets/logo.png">` 会被判成死链，而租户明明传了图。体积也必须带上：
 * 一版的上限是**整版字节**，只数文本会让"图多的站"在 studio 过、到 CRM 才被打回。
 *
 * 2026-11-13 之前这里还有一层"素材指针 + 存活校验"（`AssetFacts`）：图片有 id、
 * 草稿里只有指针，所以要额外问 CRM"这 id 还在不在"。现在图片就是文件，**存在性
 * 只剩一个问题：草稿里有没有这个路径**。
 */
export function runL0(
  files: Record<string, string>,
  blobs: readonly { path: string; bytes: number }[] = [],
  limits: Limits = FALLBACK_LIMITS,
): L0Result {
  const issues: L0Issue[] = [];
  const list = Object.entries(files).map(([path, content]) => ({ path, content }));
  const blobPaths = blobs.map((b) => b.path);

  // 1. 文件集本身（路径 / 体积 / 数量）。整版字节 = 文本 + 素材，两边一起数
  for (const msg of checkFiles(list, limits, blobs)) {
    issues.push({ code: 'file_rule', severity: 'hard', message: msg });
  }
  // 1.5 必须有 index.html：CRM 交付（`site_gate_hard_failed`）与发布都会因此拒收。
  // 写在这里而不是只留在 CRM，是因为模型自查也跑这一道 —— 两边给同一个结论。
  if (!Object.keys(files).includes('index.html')) {
    issues.push({
      code: 'no_index',
      severity: 'hard',
      message: '缺少 index.html（根路径无处可服务）',
      file: 'index.html',
    });
  }
  // 2. 站内死链（图片也算"存在"：它在草稿的 R2 那一半里）
  for (const msg of checkLocalLinks(list, blobPaths)) {
    issues.push({ code: 'dead_link', severity: 'hard', message: msg });
  }

  /**
   * 2.2 内联 `data:` 大于 2 KB（契约 §5 第 4 条）。
   *
   * 常见的错法：设计师把一张 200 KB 的 PNG 转成 base64 粘进 src。产物能跑，但
   * 这张图既不能复用也不能被 AI 看见，还会把 HTML 撑大。
   */
  for (const [path, content] of Object.entries(files)) {
    if (!/\.(html?|css)$/i.test(path)) continue;
    for (const m of content.matchAll(/data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=]+/gi)) {
      const uri = m[0];
      if (uri.length <= DATA_URI_MAX) continue;
      issues.push({
        code: 'inline_asset_too_large',
        severity: 'hard',
        message: `${path}：内联了一张 ${Math.round(uri.length / 1024)} KB 的图（data: URI）。用「换图」传成素材文件，别塞进 HTML`,
        file: path,
      });
      break; // 一个文件报一次就够，不刷屏
    }
  }

  for (const [path, content] of Object.entries(files)) {
    // 2.5 语法：HTML 标签配平 / CSS 括号 / JS 解析。写坏了就是硬项，没有商量空间。
    for (const issue of checkSyntax(path, content)) {
      issues.push({
        code: issue.code,
        severity: 'hard',
        message: `${path}:${issue.line}：${issue.message}`,
        file: path,
      });
    }

    // 3. 平台注入区不得出现在产物里
    if (normalizePath(path).ok === false && path.startsWith('_crm/')) {
      issues.push({ code: 'reserved_path', severity: 'hard', message: `${path}：_crm/ 由平台注入`, file: path });
    }
    if (!path.endsWith('.html')) continue;

    // 4. 文档骨架
    if (!/^\s*<!doctype html>/i.test(content)) {
      issues.push({ code: 'no_doctype', severity: 'hard', message: `${path}：缺少 <!doctype html>`, file: path });
    }
    if (!/<title>[^<]{1,120}<\/title>/i.test(content)) {
      issues.push({ code: 'no_title', severity: 'hard', message: `${path}：缺少 <title>`, file: path });
    }
    if (!/<meta[^>]+name=["']viewport["']/i.test(content)) {
      issues.push({ code: 'no_viewport', severity: 'hard', message: `${path}：缺少 viewport meta`, file: path });
    }

    /**
     * 5. 不许内联**可执行**脚本（JSON-LD 数据块不算）。
     *
     * 这里以前写的是"CSP 会把它拦掉"——实测线上与预览都**没有** CSP 头，所以那句话
     * 说的是"将来"而不是"现在"。真实理由：内联代码不可缓存、不可审计，而且我们一旦
     * 给产物加 CSP（安全基线），它会**静默失效**，届时全站返工。
     */
    const inline = inlineScripts(content);
    if (inline.length > 0) {
      issues.push({
        code: 'inline_script',
        severity: 'hard',
        message:
          `${path}：有内联 <script>（${inline.length} 处）。现在能跑，但加上 CSP 后会被静默拦掉；` +
          '请把代码写进 assets/xxx.js，再用 <script src="assets/xxx.js"> 引入',
        file: path,
      });
    }

    // 6. 业务数字必须来自钩子：金额一律不许出现在 HTML 文本里
    const text = textNodes(content);
    if (CURRENCY.test(text)) {
      issues.push({
        code: 'hardcoded_price',
        severity: 'hard',
        message: `${path}：正文里出现了金额（¥/$€ + 数字）。价格由 data-field 钩子填，不要写死`,
        file: path,
      });
    }
    // 7. 额度同理，但只告警：营销数字（3 秒 / 60+）允许
    if (QUOTA.test(text)) {
      issues.push({
        code: 'hardcoded_quota',
        severity: 'soft',
        message: `${path}：正文里出现了 GB/TB 额度，确认它是否该由 data-field 填`,
        file: path,
      });
    }

    // 8. 价格卡必须有可点的 CTA
    const planCards = content.match(/data-plan="[^"]*"/g) ?? [];
    const ctas = content.match(/data-plan-cta/g) ?? [];
    if (planCards.length > 0 && ctas.length < planCards.length) {
      issues.push({
        code: 'plan_cta_missing',
        severity: 'hard',
        message: `${path}：有 ${planCards.length} 个 data-plan 但只有 ${ctas.length} 个 data-plan-cta`,
        file: path,
      });
    }
  }

  return { issues, passed: !issues.some((i) => i.severity === 'hard') };
}

/** 给对话气泡用的一句话摘要 */
export function l0Summary(result: L0Result): string {
  const hard = result.issues.filter((i) => i.severity === 'hard').length;
  const soft = result.issues.length - hard;
  if (result.issues.length === 0) return 'L0 通过';
  return hard > 0 ? `L0 有 ${hard} 项硬问题 · ${soft} 项提示` : `L0 通过 · ${soft} 项提示`;
}
