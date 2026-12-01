import type { Audience, PromotionKind } from "../../promotion-types";

/** 优惠券 / 礼包 / 邀请返利共用的标题、简介与状态文案 */
export const PROMOTION_TITLES: Record<PromotionKind, string> = {
  coupon: "优惠券",
  gift: "礼包",
  referral: "邀请活动",
};

export const PROMOTION_INTROS: Record<PromotionKind, string> = {
  coupon: "让这一单少付钱。自动展示不用发码；凭码用于渠道投放与归因。",
  gift: "白送天数 / 流量。无码礼包上货架，有码礼包凭码兑换；二选一，发布后冻结。",
  referral: "唯一的「谁拉来的」来源。被邀请人首单自动用券；邀请人首单后拿推荐礼包；邀请码选填。",
};

export const PROMOTION_STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "草稿", tone: "tag-draft" },
  active: { label: "已发布", tone: "tag-active" },
  ended: { label: "已结束", tone: "tag-retired" },
};

/**
 * 人群选项。`prefix` = 定价页角标前面那句**系统生成、租户改不掉**的限制说明
 * （契约 §2.9.3）。与 `src/promotions/model.ts` 的 `audiencePrefix` 一一对应：
 * 改一边必须改另一边，否则后台预览与用户看到的会不一致。
 */
export const AUDIENCE_OPTIONS: {
  value: Audience;
  label: string;
  hint: string;
  prefix: string;
}[] = [
  { value: "all", label: "所有人", hint: "不看新老，谁都能用", prefix: "" },
  { value: "new", label: "新客（还没付过钱）", hint: "付过一次就不再算新客", prefix: "限新用户" },
  { value: "existing", label: "老客（当前有订阅）", hint: "续费 / 加购场景（含试用中）", prefix: "限续费用户" },
  { value: "expiring", label: "快到期（挽回）", hint: "N 天内到期；每天自动扫描", prefix: "限N天内到期" },
  { value: "expired", label: "已过期（召回）", hint: "订阅已结束（曾经有订阅）", prefix: "限订阅已结束" },
  { value: "specific", label: "指定客户", hint: "只在名单里的用户看到、能用；名单不公开", prefix: "仅限指定用户" },
];
