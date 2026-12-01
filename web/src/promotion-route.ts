/**
 * 营销活动的页面路由：优惠券 / 礼包 / 邀请返利，各有列表、新建、详情、编辑四个入口。
 * 编辑只对草稿开放；发布后的活动进详情（规则只读 + 券码管理）。
 *
 * 与 `plan-route.ts` 一样单独成文件：`nav.ts` 依赖 `window`，这里保持纯函数，
 * 便于在 Node 单测里解析路由。
 */

export type PromotionKindKey = "coupon" | "gift" | "referral";

const SLUGS: Record<PromotionKindKey, string> = {
  coupon: "coupons",
  gift: "gifts",
  referral: "referrals",
};

const KIND_BY_SLUG: Record<string, PromotionKindKey> = {
  coupons: "coupon",
  gifts: "gift",
  referrals: "referral",
};

export const PROMOTION_KINDS: PromotionKindKey[] = ["coupon", "gift", "referral"];

export type PromotionRoute =
  | { kind: PromotionKindKey; mode: "list" }
  | { kind: PromotionKindKey; mode: "new" }
  | { kind: PromotionKindKey; mode: "detail"; id: number }
  | { kind: PromotionKindKey; mode: "edit"; id: number };

export function promotionListPath(kind: PromotionKindKey): string {
  return `/marketing/${SLUGS[kind]}`;
}

export function promotionNewPath(kind: PromotionKindKey): string {
  return `${promotionListPath(kind)}/new`;
}

export function promotionDetailPath(kind: PromotionKindKey, id: number): string {
  return `${promotionListPath(kind)}/${id}`;
}

export function promotionEditPath(kind: PromotionKindKey, id: number): string {
  return `${promotionDetailPath(kind, id)}/edit`;
}

/** `/marketing/coupons|gifts|referrals[/new|/:id|/:id/edit]`；其它返回 null */
export function parsePromotionRoute(path: string): PromotionRoute | null {
  const m = /^\/marketing\/(coupons|gifts|referrals)(?:\/(new)|(\/\d+)(\/edit)?)?\/?$/.exec(path);
  if (!m) return null;
  const kind = KIND_BY_SLUG[m[1]!]!;
  if (m[2]) return { kind, mode: "new" };
  if (m[3]) {
    const id = Number(m[3].slice(1));
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return { kind, mode: m[4] ? "edit" : "detail", id };
  }
  return { kind, mode: "list" };
}
