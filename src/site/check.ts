/**
 * 平台检查：**唯一实现**。studio 用 Worker Loader 执行，CRM 发布时直接调用。
 *
 * 输入只有文件集、素材路径/体积、契约 capabilities、limits、可选真实 scope；
 * 引擎由调用方传入（studio 的 Loader wrapper 从 `render.mjs` 取，CRM 直接 import）。
 * 输出 issues（hard/soft）与 passed；不含租户数据、不读 DB。
 */
import { runL0 } from './check/l0';
import { checkRefs, collectRefs } from './check/refs';
import { checkRendered } from './check/rendered';

import type { CheckInput, CheckResult, L0Issue, RenderFn } from './check/types';

export function runChecks(input: CheckInput, render: RenderFn): CheckResult {
  const l0 = runL0(input.files, input.blobs, input.limits);
  const refs = checkRefs(collectRefs(input.files), input.caps);
  const rendered = checkRendered(input.files, input.caps, input.scope, render);
  const issues: L0Issue[] = [...l0.issues, ...refs, ...rendered];
  return { issues, passed: !issues.some((i) => i.severity === 'hard') };
}

export type { CheckInput, CheckResult, CheckCapability, CheckField, L0Issue, Limits, RenderFn, Scope } from './check/types';
