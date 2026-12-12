/**
 * 给闸门渲染用的**合成数据**：按契约能力项推出一份"形状正确、内容无意义"的
 * scope。
 *
 * ## 为什么可以合成
 *
 * 这一层只问**技术问题**：模板引用的路径在渲染后还取得到吗？`data-repeat` 条目里
 * 用的字段名拼对了吗？回答它不需要租户的真实文案 —— 需要的是**契约的形状**，而
 * 形状来自 CRM 的 `capabilities`，不是我们编的。
 *
 * ## 为什么必须和真实数据分开
 *
 * 真实数据（草稿设置 → `/api/site/scope`）要会话、要 CRM 可达，落在 DO 里根本没这东西；而
 * `check_draft` 是模型在 DO 里自查，它必须能跑。合成数据让它不依赖网络即可判
 * "结构对不对"。**值层面的问题（真实数据里为空、缺字段）仍由发布时那一轮拦**
 * （`outputShaOf().missing` + CRM 的校验），两者不重叠、也不互相替代。
 *
 * ## 输出的确定性
 *
 * 所有值都是常量，不含时间与随机数：同一个契约渲染出同一段字节，前缀缓存和单测
 * 都能靠它。
 */

import type { CheckCapability, Scope } from './types';

/** 集合合成几条。2 条足够证明"重复得起来"，也不至于把输出撑大。 */
const SAMPLE_ITEMS = 2;

const str = (value: string) => value;

/** 一个标量值。按 kind 给个**合法**形状（颜色要能进 CSS，asset 要像路径，…）。 */
function scalarOf(kind: string, values?: readonly string[]): string {
  switch (kind) {
    case 'color':
      return '#000000';
    case 'email':
      return 'ops@example.com';
    case 'asset':
      return 'assets/sample.svg';
    case 'url':
      return 'https://example.com/';
    case 'enum':
      return values?.[0] ?? str('x');
    default:
      return str('x');
  }
}

/** 集合条目的一个字段（只取闸门用得着的两列，别绑死 CRM 的完整形状） */
interface FieldSpec {
  kind?: string;
  values?: readonly string[];
}

/** 集合的一条：字段按契约给形状；没声明字段时给空对象（引用会如实报缺失）。 */
function itemOf(fields?: Record<string, FieldSpec>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, spec] of Object.entries(fields ?? {})) {
    out[name] = scalarOf(spec.kind ?? 'text', spec.values);
  }
  return out;
}

function put(scope: Scope, path: string, value: unknown): void {
  const segments = path.split('.');
  let cursor: Record<string, unknown> = scope;
  for (const segment of segments.slice(0, -1)) {
    const next = cursor[segment];
    if (!next || typeof next !== 'object') {
      const created: Record<string, unknown> = {};
      cursor[segment] = created;
      cursor = created;
      continue;
    }
    cursor = next as Record<string, unknown>;
  }
  cursor[segments[segments.length - 1]!] = value;
}

/**
 * 契约 → 合成 scope。`collection` 给 2 条，其余按 kind 给常量。
 *
 * 有 `default` 的字段优先用 `default`（那是租户真的会看到的兜底文案，比 `x` 更
 * 接近现实，也不会把"留空会怎样"这种分支藏起来）。
 */
export function gateScopeOf(caps: CheckCapability[]): Scope {
  const scope: Scope = {};
  for (const cap of caps) {
    if (cap.kind === 'collection') {
      const items = Array.from({ length: SAMPLE_ITEMS }, () => itemOf(cap.items?.fields));
      put(scope, cap.path, items);
      continue;
    }
    const value = cap.default && cap.kind !== 'enum' ? cap.default : scalarOf(cap.kind, cap.values);
    put(scope, cap.path, value);
  }
  return scope;
}
