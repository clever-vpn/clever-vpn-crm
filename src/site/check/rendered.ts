/**
 * 渲染后检查（L0 的第三段）：**按契约把页面真渲染一遍**，看有没有东西掉出来。
 *
 * 和 `l0.ts` 的分工：
 *
 *   · `l0.ts` 看**源文件**：标签配平、缺 doctype、写死金额、站内死链……
 *   · `contract.ts`（H1）看**引用**：`{{x.y}}` 的 `x.y` 在契约里吗？只查带点的
 *     路径与 `data-repeat` / `data-if` 的值 —— `data-repeat` 内部的条目字段它明确
 *     不管（那是条目作用域）。
 *   · 这里补上**只有渲染才知道的事**：条目字段拼错了、`{{}}` 写法畸形残留在产物
 *     里。用 `gateScopeOf()` 的合成数据渲染，所以不需要 CRM 的 settings 可达。
 *
 * 渲染器来自 CRM（`SiteEngine`），不是本仓副本。
 */

import { gateScopeOf } from './sample';

import type { CheckCapability, L0Issue, RenderFn, Scope } from './types';

/** 运行期才有值的根路径：不在契约里是**正常**的，不是拼写错误 */
export const RESERVED_ROOTS: ReadonlySet<string> = new Set([
  'plans',
  'orders',
  'subscription',
  'me',
]);

/**
 * 每个页面按契约渲染一次，把"取不到值的路径"变成硬项。
 *
 * 只用 `missing`（渲染器已经做了两件事：取不到值记一笔、指令之外残留的 `{{}}` 也
 * 记一笔）。不检查设计好不好 —— 那是租户的事。
 */
export function checkRendered(
  files: Record<string, string>,
  caps: CheckCapability[],
  scope: Scope | undefined,
  render: RenderFn,
): L0Issue[] {
  const actual = scope ?? gateScopeOf(caps);
  const issues: L0Issue[] = [];
  for (const path of Object.keys(files).sort()) {
    if (!/\.html?$/i.test(path)) continue;
    const out = render(files[path]!, actual);
    const seen = new Set<string>();
    for (const ref of out.missing) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      const root = ref.split('.')[0] ?? ref;
      if (RESERVED_ROOTS.has(root)) continue;
      issues.push({
        code: 'render_missing',
        severity: 'hard',
        message: `${path}：渲染后取不到「${ref}」—— 检查拼写；data-repeat 条目里只能用契约声明过的字段`,
        file: path,
      });
    }
  }
  return issues;
}
