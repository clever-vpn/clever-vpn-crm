/** H1：模板引用的路径必须在契约的 capabilities 里（与 studio 的 H1 同一份） */
import type { CheckCapability, L0Issue } from './types';

export interface Reference {
  file: string;
  path: string;
  from: 'token' | 'repeat' | 'if';
}

const TOKEN_RE = /\{\{\s*([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*)\s*\}\}/g;
const ATTR_RE = /\b(data-repeat|data-if|data-as)\s*=\s*"([^"]*)"/g;

/** 抽出"必须存在于契约里"的引用（排除裸名与 data-as 别名） */
export function collectRefs(files: Record<string, string>): Reference[] {
  const out: Reference[] = [];
  for (const [file, content] of Object.entries(files)) {
    if (!file.endsWith('.html')) continue;

    const aliases = new Set<string>();
    for (const m of content.matchAll(ATTR_RE)) {
      if (m[1] !== 'data-as') continue;
      const name = m[2]!.trim();
      if (name) aliases.add(name);
    }

    for (const m of content.matchAll(TOKEN_RE)) {
      const path = m[1]!;
      if (!path.includes('.')) continue;
      if (aliases.has(path.split('.')[0]!)) continue;
      out.push({ file, path, from: 'token' });
    }
    for (const m of content.matchAll(ATTR_RE)) {
      if (m[1] === 'data-as') continue;
      const path = m[2]!.trim();
      if (!path) continue;
      out.push({ file, path, from: m[1] === 'data-if' ? 'if' : 'repeat' });
    }
  }
  return out;
}

export function checkRefs(refs: Reference[], caps: CheckCapability[]): L0Issue[] {
  const paths = new Set(caps.map((c) => c.path));
  const kinds = new Map(caps.map((c) => [c.path, c.kind] as const));
  const issues: L0Issue[] = [];
  for (const ref of refs) {
    if (ref.from === 'repeat') {
      const kind = kinds.get(ref.path);
      if (!kind) {
        issues.push({
          code: 'unknown_path',
          severity: 'hard',
          message: `${ref.file}：data-repeat 用了契约里没有的字段「${ref.path}」。AI 不能新增字段 —— 需要它请让平台加`,
          file: ref.file,
        });
      } else if (kind !== 'collection') {
        issues.push({
          code: 'not_a_collection',
          severity: 'hard',
          message: `${ref.file}：data-repeat 只能用在集合上，「${ref.path}」是 ${kind}`,
          file: ref.file,
        });
      }
      continue;
    }
    if (!paths.has(ref.path)) {
      issues.push({
        code: 'unknown_path',
        severity: 'hard',
        message: `${ref.file}：${
          ref.from === 'if' ? 'data-if' : '{{}}'
        } 用了契约里没有的字段「${ref.path}」`,
        file: ref.file,
      });
    }
  }
  return issues;
}
