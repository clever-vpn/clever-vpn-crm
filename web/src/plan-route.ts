/**
 * 套餐页路由：列表 / 新建 / 编辑。
 *
 * 单独成文件（而不是放进 `nav.ts`）是为了能在 Node 单测里直接 import ——
 * `nav.ts` 模块级依赖 `panelBase.ts`（`window`）。`nav.ts` 会 re-export 这里，
 * 页面仍从 `nav` 取路由，和支付网关的用法保持一致。
 */
import { PLAN_ID_RE } from "./pages/plan-form";

export const PLAN_LIST_PATH = "/plans";
export const PLAN_NEW_PATH = `${PLAN_LIST_PATH}/new`;

export type PlanRoute =
  | { kind: "list" }
  | { kind: "new" }
  | { kind: "edit"; id: string };

export function planEditPath(id: string): string {
  return `${PLAN_LIST_PATH}/${encodeURIComponent(id)}/edit`;
}

/** `/plans`、`/plans/new`、`/plans/:id/edit`；其它返回 null（交给 Shell 兜底） */
export function parsePlanRoute(path: string): PlanRoute | null {
  if (path === PLAN_LIST_PATH || path === `${PLAN_LIST_PATH}/`) return { kind: "list" };
  if (path === PLAN_NEW_PATH) return { kind: "new" };

  const m = /^\/plans\/([^/]+)\/edit$/.exec(path);
  if (!m) return null;
  let id: string;
  try {
    id = decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
  return PLAN_ID_RE.test(id) ? { kind: "edit", id } : null;
}
