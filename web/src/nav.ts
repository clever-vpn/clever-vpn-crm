/**
 * 面板内导航 + 未保存拦截。
 *
 * Shell 的 `usePathname` 监听 `popstate`/`crm:navigate`；页面只调 `navigate()`，
 * 不直接碰 history。编辑器注册 `setNavGuard`，列表/侧栏/面包屑都走同一道闸。
 */
import { PANEL_BASE } from "./pages/panelBase";

let guard: ((href: string) => boolean) | null = null;

/** 注册导航守卫；参数是目标面板内路径（如 /payments/gateways） */
export function setNavGuard(fn: (href: string) => boolean): () => void {
  guard = fn;
  return () => {
    if (guard === fn) guard = null;
  };
}

/** 当前是否允许离开（没有守卫 = 允许） */
export function canNavigate(href: string): boolean {
  return !guard || guard(href);
}

export function navigate(href: string): void {
  if (!canNavigate(href)) return;
  const target = PANEL_BASE + href;
  if (window.location.pathname === target) return;
  window.history.pushState(null, "", target);
  window.dispatchEvent(new Event("crm:navigate"));
}

export type GatewayRoute =
  | { kind: "list" }
  | { kind: "new" }
  | { kind: "edit"; id: number };

/** `/payments/gateways`、`/new`、`/:id/edit`；其它返回 null */
export function parseGatewayRoute(path: string): GatewayRoute | null {
  if (path === "/payments/gateways" || path === "/payments/gateways/") return { kind: "list" };
  if (path === "/payments/gateways/new") return { kind: "new" };
  const m = /^\/payments\/gateways\/(\d+)\/edit$/.exec(path);
  if (m) {
    const id = Number(m[1]);
    if (Number.isSafeInteger(id) && id > 0) return { kind: "edit", id };
  }
  return null;
}

export const GATEWAY_LIST_PATH = "/payments/gateways";

/**
 * 套餐路由（列表 / 新建 / 编辑）。
 *
 * 实现在纯模块 `./plan-route`（可在 Node 单测里直接 import），这里只做 re-export，
 * 让页面与网关一样统一从 `nav` 取路由。
 */
export {
  PLAN_LIST_PATH,
  PLAN_NEW_PATH,
  planEditPath,
  parsePlanRoute,
  type PlanRoute,
} from "./plan-route";

/**
 * 营销活动路由（优惠券 / 礼包 / 邀请返利：列表、新建、编辑）。
 * 实现在纯模块 `./promotion-route`，这里只做 re-export，页面统一从 `nav` 取路由。
 */
export {
  PROMOTION_KINDS,
  parsePromotionRoute,
  promotionDetailPath,
  promotionEditPath,
  promotionListPath,
  promotionNewPath,
  type PromotionKindKey,
  type PromotionRoute,
} from "./promotion-route";
