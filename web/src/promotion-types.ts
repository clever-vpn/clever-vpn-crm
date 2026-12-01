/**
 * 促销的结构类型（纯类型模块）。
 *
 * 单独成文件的原因与 `plan-types.ts` 一样：`web/src/api.ts` 里有 `fetch` / Cookie
 * 这类浏览器运行时写法，而 `test/web/*` 的纯逻辑单测跑在 Node（root tsconfig 没有 DOM lib）。
 * 把类型抽出来后，`pages/promotion/promotion-form.ts` 及其测试都不再拉进 `api.ts`。
 *
 * `api.ts` 仍然 re-export 这些类型，页面继续从 `../api` 取，调用侧不用改。
 */
import type { PlanKind } from "./plan-types";

/** coupon = 优惠券（改订单金额）；gift = 礼包（改权益）；referral = 邀请返利（关系 + 双方奖励） */
export type PromotionKind = "coupon" | "gift" | "referral";
/** 人群：全员 / 新客 / 老客 / 快到期 / 已过期 / 点名 */
export type Audience = "all" | "new" | "existing" | "expiring" | "expired" | "specific";
/** 礼包奖励项：只改权益，不改金额。两个维度互相独立，不适用于当前套餐的会被忽略 */
export interface GiftRewards {
  days: number;
  gb: number;
}
export interface PromotionCodeView {
  id: number;
  code: string;
  batch_id: string | null;
  max_uses: number;
  used: number;
  status: string;
  expires_at: string | null;
  note: string | null;
  created_at: string;
}
export type PromotionStatus = "draft" | "active" | "ended";
export type BenefitType = "amount" | "percent";
export type RewardType = "days" | "gb" | "none";

/**
 * 后台视图。`auto_apply` = 「不用码就生效」。
 * 与 `src/admin/promotions.ts` 的 `view()` 一一对应。
 */
export interface PromotionView {
  id: number;
  /** 优惠券是否「不用码就生效」（礼包 / 邀请恒为 false） */
  auto_apply: boolean;
  name: string;
  kind: PromotionKind;
  benefit_type: BenefitType;
  /** amount = 分；percent = 1–100 */
  benefit_value: number;
  min_subtotal_minor: number;
  limit_plan_kinds: PlanKind[];
  limit_plan_ids: string[];
  /** 礼包奖励项（kind=gift 才有意义） */
  rewards: GiftRewards;
  /** 领取成功后是否发**收据**邮件（默认 false：结果已经同步显示在页面上） */
  notify: boolean;
  audience: Audience;
  /** audience=expiring 时必填（N 天内到期） */
  audience_days: number | null;
  cooldown_hours: number | null;
  new_user_within_days: number | null;
  starts_at: string | null;
  ends_at: string | null;
  max_uses: number | null;
  max_uses_per_customer: number;
  badge_label: string | null;
  /** 定价页上用户真正看到的那句话（含系统生成的人群前缀），只读 */
  badge_label_full: string | null;
  visible: boolean;
  referrer_reward_type: RewardType | null;
  referrer_reward_value: number | null;
  referee_reward_type: RewardType | null;
  referee_reward_value: number | null;
  status: PromotionStatus;
  /** 已核销次数 */
  uses?: number;
  /** 码统计：个数 / 可用个数 / 总容量（null = 有不限量的码） */
  code_stats?: { codes: number; active: number; capacity: number | null };
  /** 邀请效果（kind=referral）：已邀请 / 已首单 / 推荐礼包 */
  referral_stats?: {
    bound: number;
    first_paid: number;
    gifts_pending: number;
    gifts_claimed: number;
  };
}

/** 邀请效果页的汇总 */
export interface ReferralEffectStats {
  bound: number;
  first_paid: number;
  /** 被邀请人首单优惠券已用 */
  discount_used: number;
  /** 推荐礼包待领 / 已领 */
  gifts_pending: number;
  gifts_claimed: number;
  /** 推荐礼包**实际到账**的权益 */
  gift_days: number;
  gift_gb: number;
}

/** 邀请效果页的一条邀请关系 */
export interface ReferralEffectRow {
  id: number;
  created_at: string;
  rewarded_at: string | null;
  gift_type: string | null;
  gift_value: number | null;
  referee_email: string;
  referrer_email: string;
  gift_state: string | null;
  claimed_at: string | null;
  discount_used: boolean;
}

export type PromotionDraft = Omit<
  PromotionView,
  "id" | "status" | "uses" | "badge_label_full" | "code_stats"
>;
