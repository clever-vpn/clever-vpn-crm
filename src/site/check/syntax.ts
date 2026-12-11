/**
 * 语法层：给 L0 闸门补上"这段代码本身写坏了没有"。
 *
 * 为什么必须有：L0 原来只查骨架（doctype / title / viewport / 内联 script / 写死的价格），
 * 一行 `if (a {` 或者少一个 `}` 它照样放行 —— 于是错误只在浏览器里暴露，而浏览器里
 * 我们已经看不出是哪一步写坏的。**语法错误是硬项**：它没有任何"设计取舍"的空间。
 *
 * 三种语言的检查强度不一样，原因写在各自的函数上：
 *
 *   · JS   —— 用真解析器（acorn）。正则判语法只会骗自己。
 *   · CSS  —— 括号/注释/字符串配平。够用：CSS 没有"语法正确但语义错"之外的坑。
 *   · HTML —— 标签配平 + 原始文本元素边界。不用完整解析器：HTML5 允许省略闭合标签
 *             （`<li>`、`<p>`），严格解析器会把合法页面判成错误。
 *
 * 这里**只判技术有效性**，不评设计（与闸门其余部分同一口径）。
 */

import { parse } from 'acorn';

export interface SyntaxIssue {
  file: string;
  /** 稳定的机器码，测试与统计用 */
  code: string;
  message: string;
  /** 1 起的行号 */
  line: number;
}

/** HTML 里没有闭合标签的元素（HTML5 void elements）。 */
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/**
 * 允许省略结束标签的元素（HTML5 §13.1.2.4 的常见几个）。
 *
 * 为什么需要：`<ul><li>a<li>b</ul>` 是**合法** HTML，严格配平会把它判成错误。
 * 这里只处理最常见的省略规则，不做完整 HTML5 树构建 —— 目标是抓"真写坏了"，
 * 不是当浏览器。
 */
const OPTIONAL_END = new Set(['li', 'dt', 'dd', 'p', 'option', 'optgroup', 'td', 'th', 'tr', 'thead', 'tbody', 'tfoot']);

/** 这些元素出现时，前面未闭合的 `<p>` 会被隐式关掉。 */
const CLOSES_P = new Set([
  'div', 'p', 'ul', 'ol', 'dl', 'table', 'section', 'article', 'aside', 'header', 'footer',
  'nav', 'main', 'form', 'blockquote', 'pre', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

/** 内容不是 HTML 的元素：内部不解析标签，要整段跳过。 */
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'pre']);

function lineAt(source: string, index: number): number {
  let line = 1;
  for (let at = 0; at < index && at < source.length; at += 1) {
    if (source.charCodeAt(at) === 10) line += 1;
  }
  return line;
}

/** 检查一个 HTML 文件。返回空数组 = 语法没问题。 */
export function checkHtml(file: string, source: string): SyntaxIssue[] {
  const issues: SyntaxIssue[] = [];
  const stack: { tag: string; index: number }[] = [];
  let at = 0;

  while (at < source.length) {
    const open = source.indexOf('<', at);

    // 注释
    if (open === -1) break;
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      if (end === -1) {
        issues.push({ file, code: 'unterminated_comment', line: lineAt(source, open), message: '注释没有闭合（缺 -->）' });
        return issues;
      }
      at = end + 3;
      continue;
    }
    // doctype / 处理指令
    if (source.startsWith('<!', open) || source.startsWith('<?', open)) {
      const end = source.indexOf('>', open);
      if (end === -1) {
        issues.push({ file, code: 'unterminated_tag', line: lineAt(source, open), message: '<! 声明没有闭合' });
        return issues;
      }
      at = end + 1;
      continue;
    }

    const match = /^<\/?([a-zA-Z][a-zA-Z0-9:-]*)/.exec(source.slice(open, open + 64));
    if (!match) {
      at = open + 1;
      continue;
    }
    const tag = match[1]!.toLowerCase();
    const closing = source[open + 1] === '/';
    const end = source.indexOf('>', open);
    if (end === -1) {
      issues.push({ file, code: 'unterminated_tag', line: lineAt(source, open), message: `<${tag}> 标签没有闭合（缺 >）` });
      return issues;
    }
    const selfClosing = source[end - 1] === '/';

    if (closing) {
      // 先弹掉"本来就不用写"的结尾：`</ul>` 之前没闭合的 `<li>` 不算错。
      while (stack.length > 0) {
        const last = stack[stack.length - 1]!;
        if (last.tag === tag || !OPTIONAL_END.has(last.tag)) break;
        stack.pop();
      }
      const top = stack.pop();
      if (!top) {
        issues.push({ file, code: 'stray_end_tag', line: lineAt(source, open), message: `多余的 </${tag}>（前面没有对应的开始标签）` });
      } else if (top.tag !== tag) {
        issues.push({
          file,
          code: 'mismatched_end_tag',
          line: lineAt(source, open),
          message: `</${tag}> 与第 ${lineAt(source, top.index)} 行的 <${top.tag}> 不匹配`,
        });
      }
      at = end + 1;
      continue;
    }

    if (!selfClosing) {
      if (VOID_TAGS.has(tag)) {
        // void 元素不压栈
      } else if (RAW_TEXT_TAGS.has(tag)) {
        const close = source.toLowerCase().indexOf(`</${tag}`, end);
        if (close === -1) {
          issues.push({ file, code: 'unterminated_raw_text', line: lineAt(source, open), message: `<${tag}> 没有结束标签` });
          return issues;
        }
        at = source.indexOf('>', close) + 1;
        continue;
      } else {
        // `<li>a<li>b`：同名可省略标签，前一个隐式结束。
        const last = stack[stack.length - 1];
        if (last && last.tag === tag && OPTIONAL_END.has(tag)) stack.pop();
        // `<p>x<div>`：块级元素前的 `<p>` 隐式结束。
        if (last && last.tag === 'p' && CLOSES_P.has(tag)) stack.pop();
        stack.push({ tag, index: open });
      }
    }
    at = end + 1;
  }

  // 剩下的就是没闭合的；从最外层开始报，一个文件只报一条，避免刷屏。
  const leftover = stack[0];
  if (leftover) {
    issues.push({
      file,
      code: 'unclosed_tag',
      line: lineAt(source, leftover.index),
      message: `<${leftover.tag}> 没有闭合（还有 ${stack.length} 个标签没关）`,
    });
  }
  return issues;
}

/** 检查一个 CSS 文件：括号、注释、字符串。 */
export function checkCss(file: string, source: string): SyntaxIssue[] {
  const issues: SyntaxIssue[] = [];
  let depth = 0;
  let openIndex = 0;
  let at = 0;

  while (at < source.length) {
    const char = source[at];

    if (char === '/' && source[at + 1] === '*') {
      const end = source.indexOf('*/', at + 2);
      if (end === -1) {
        issues.push({ file, code: 'unterminated_comment', line: lineAt(source, at), message: '注释没有闭合（缺 */）' });
        return issues;
      }
      at = end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      let cursor = at + 1;
      while (cursor < source.length && source[cursor] !== char) {
        if (source[cursor] === '\\') cursor += 1;
        if (source[cursor] === '\n') break; // 未闭合的字符串不能跨行
        cursor += 1;
      }
      if (source[cursor] !== char) {
        issues.push({ file, code: 'unterminated_string', line: lineAt(source, at), message: '字符串没有闭合' });
        return issues;
      }
      at = cursor + 1;
      continue;
    }
    if (char === '{') {
      depth += 1;
      openIndex = at;
    } else if (char === '}') {
      depth -= 1;
      if (depth < 0) {
        issues.push({ file, code: 'unexpected_brace', line: lineAt(source, at), message: '多余的 }' });
        return issues;
      }
    }
    at += 1;
  }

  if (depth > 0) {
    issues.push({ file, code: 'unclosed_block', line: lineAt(source, openIndex), message: `还有 ${depth} 个 { 没有闭合` });
  }
  return issues;
}

/** 检查一个 JS 文件：真解析，报第一条语法错误就够（后面的都是它的连锁反应）。 */
export function checkJs(file: string, source: string): SyntaxIssue[] {
  try {
    parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      // 体积小、但保持"浏览器里怎么跑就怎么判"：顶层 await、import 都算合法。
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: false,
    });
    return [];
  } catch (error) {
    const position = (error as { loc?: { line: number; column: number } }).loc;
    const message = (error as Error).message.replace(/\s*\(\d+:\d+\)$/, '');
    return [
      {
        file,
        code: 'js_syntax',
        line: position?.line ?? 1,
        message: position ? `${message}（第 ${position.line} 行第 ${position.column + 1} 列）` : message,
      },
    ];
  }
}

/** 按扩展名分派。非代码文件返回空数组。 */
export function checkSyntax(file: string, source: string): SyntaxIssue[] {
  const lower = file.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.svg')) {
    // SVG 也是 XML，但浏览器容错度极高；只查标签配平，够用。
    return checkHtml(file, source);
  }
  if (lower.endsWith('.css')) return checkCss(file, source);
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return checkJs(file, source);
  return [];
}
