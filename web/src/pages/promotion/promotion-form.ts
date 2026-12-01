/**
 * 促销活动表单的纯逻辑：默认草稿、送达方式、范围模式、派生文案、校验。
 *
 * 页面（`Form.tsx` / `PromotionEditor.tsx` / `PromotionDetail.tsx`）只做渲染与调用；
 * 这些函数不碰 DOM、不调接口，单测覆盖（`test/web/promotion-form.test.ts`）。
 * 规则以服务端 `src/promotions/model.ts` 与 `src/admin/promotions.ts` 为准。
 *
 * **码不在这层**：规则只回答"自动展示还是凭码使用"；码的批次形状（共享 / 一人一码）
 * 归发布后的券码页。发布后规则冻结，改规则 = 复制为新草稿。
 */
import { AUDIENCE_OPTIONS } from "./constants";

import type { PlanKind } from "../../plan-types";
import type { Audience, PromotionDraft, PromotionKind } from "../../promotion-types";

/** 定价页 / 后台通用的人群选项（`constants.ts` 的副本，供纯函数使用） */
export type AudienceOption = (typeof AUDIENCE_OPTIONS)[number];

/**
 * 规则级的送达方式：只有两种。
 *
 * 共享码 / 一人一码不是规则，而是券码批次的形状（1 码 × N 次 vs N 码 × 1 次），
 * 在发布后的「券码」页决定。
 */
export type RuleDelivery = "auto" | "code";

export const RULE_DELIVERY_OPTIONS: { value: RuleDelivery; label: string; desc: string }[] = [
  { value: "auto", label: "自动展示", desc: "不用码，定价页直接显示折后价" },
  { value: "code", label: "凭码使用", desc: "用户输入码后抵扣；码在发布后生成" },
];

/** 草案 → 规则级送达方式 */
export function ruleDeliveryOf(draft: Pick<PromotionDraft, "auto_apply">): RuleDelivery {
  return draft.auto_apply ? "auto" : "code";
}

/** 生效范围的三选一（服务端 kinds 与 ids 是"同时满足"，界面只让选一种） */
export type PlanScopeMode = "all" | "kinds" | "plans";

export const PLAN_SCOPE_OPTIONS: { value: PlanScopeMode; label: string }[] = [
  { value: "all", label: "全部套餐" },
  { value: "kinds", label: "按类型" },
  { value: "plans", label: "指定套餐" },
];

export const PLAN_KINDS: { value: PlanKind; label: string }[] = [
  { value: "period", label: "周期套餐" },
  { value: "traffic", label: "流量套餐" },
  { value: "addon", label: "加购包" },
];

export const PLAN_KIND_LABELS: Record<PlanKind, string> = {
  period: "周期套餐",
  traffic: "流量套餐",
  addon: "加购包",
};

/**
 * 新建草稿。
 *
 * 优惠券默认「自动展示」：目标是"让这一单少付钱"，绝大多数场景不需要码；
 * 活动仍是草稿，必须在列表里点「发布」才生效。
 */
export function emptyDraft(kind: PromotionKind): PromotionDraft {
  return {
    name: "",
    kind,
    auto_apply: kind === "coupon",
    benefit_type: "amount",
    benefit_value: kind === "gift" ? 0 : 300,
    min_subtotal_minor: 0,
    limit_plan_kinds: [],
    limit_plan_ids: [],
    rewards: { days: kind === "gift" ? 7 : 0, gb: 0 },
    // 礼包的感知来自货架卡片，不靠邮件：收据邮件默认关（与 schema 一致）
    notify: false,
    // 礼包必须有现订阅才能领，默认「所有人；实际由适用订阅过滤」；不能用 new
    audience: kind === "referral" ? "new" : "all",
    audience_days: null,
    cooldown_hours: null,
    new_user_within_days: null,
    starts_at: null,
    ends_at: null,
    max_uses: null,
    max_uses_per_customer: 1,
    badge_label: "",
    visible: true,
    referrer_reward_type: kind === "referral" ? "days" : null,
    referrer_reward_value: kind === "referral" ? 7 : null,
    // 被邀请人的奖励是首单优惠券（benefit_*）；不再另发推荐礼包
    referee_reward_type: null,
    referee_reward_value: null,
  };
}

/** 草案里的范围 → 三选一模式（旧数据二者都有时按"指定套餐"显示） */
export function planScopeOf(draft: Pick<PromotionDraft, "limit_plan_kinds" | "limit_plan_ids">): {
  mode: PlanScopeMode;
  kinds: PlanKind[];
  ids: string[];
} {
  if (draft.limit_plan_ids.length > 0) {
    return { mode: "plans", kinds: draft.limit_plan_kinds, ids: draft.limit_plan_ids };
  }
  if (draft.limit_plan_kinds.length > 0) {
    return { mode: "kinds", kinds: draft.limit_plan_kinds, ids: [] };
  }
  return { mode: "all", kinds: [], ids: [] };
}

/**
 * 切换范围模式时清掉另一边 —— 服务端对 kinds 与 ids 是"同时满足"，
 * 界面只允许一种，避免选出"周期套餐 + 某个流量套餐"这种谁都命不中的组合。
 */
export function applyPlanScope(
  mode: PlanScopeMode,
  kinds: PlanKind[] = [],
  ids: string[] = [],
): Pick<PromotionDraft, "limit_plan_kinds" | "limit_plan_ids"> {
  if (mode === "kinds") return { limit_plan_kinds: kinds, limit_plan_ids: [] };
  if (mode === "plans") return { limit_plan_kinds: [], limit_plan_ids: ids };
  return { limit_plan_kinds: [], limit_plan_ids: [] };
}

/** 分 → `¥3`（整数去掉 .00）/ `¥3.50` */
export function yuanText(minor: number): string {
  return `¥${(minor / 100).toFixed(2).replace(/\.00$/, "")}`;
}

/** 力度的一句话（列表、摘要、派生名称共用一套口径） */
export function benefitText(draft: Pick<PromotionDraft, "benefit_type" | "benefit_value">): string {
  return draft.benefit_type === "percent"
    ? `减 ${draft.benefit_value}%`
    : `立减 ${yuanText(draft.benefit_value)}`;
}

const AUDIENCE_SHORT: Record<Audience, string> = {
  all: "所有人",
  new: "新客",
  existing: "老客",
  expiring: "快到期",
  expired: "已过期",
  specific: "指定客户",
};

/** 派生名称（后台可见）：`人群 · 力度`，最多 60 字 */
export function derivedName(draft: PromotionDraft): string {
  return `${AUDIENCE_SHORT[draft.audience]} · ${benefitText(draft)}`.slice(0, 60);
}

/** 角标文案（用户看到的后半句）；留空时用力度兜底，保证自动券一定说得出话 */
export function derivedBadge(draft: PromotionDraft): string {
  const body = (draft.badge_label ?? "").trim();
  return body || benefitText(draft);
}

/**
 * 定价页角标预览：`系统人群前缀 · 租户文案`。
 * 与服务端 `promoBadgeText()`（`src/promotions/model.ts`）同一规则。
 */
export function badgePreview(draft: PromotionDraft): string {
  const prefix =
    draft.audience === "expiring"
      ? `限${draft.audience_days ?? 7}天内到期`
      : (AUDIENCE_OPTIONS.find((option) => option.value === draft.audience)?.prefix ?? "");
  const body = derivedBadge(draft);
  return prefix ? `${prefix} · ${body}` : body;
}

/** 有效期一句话；列表与详情共用 */
export function windowText(draft: Pick<PromotionDraft, "starts_at" | "ends_at">): string {
  const day = (iso: string | null): string | null => {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const start = day(draft.starts_at);
  const end = day(draft.ends_at);
  if (start && end) return `${start} → ${end}`;
  if (start) return `${start} 起`;
  if (end) return `至 ${end}`;
  return "长期";
}

/** 人群一句话；列表与详情共用 */
export function audienceText(
  draft: Pick<PromotionDraft, "audience" | "audience_days">,
  targetCount?: number,
): string {
  if (draft.audience === "specific") {
    return targetCount === undefined ? "指定客户" : `指定客户 ${targetCount} 位`;
  }
  if (draft.audience === "expiring") {
    return `快到期 ${draft.audience_days ?? 7} 天内`;
  }
  return AUDIENCE_SHORT[draft.audience];
}

export interface PromotionFormState {
  scopeMode: PlanScopeMode;
  targetCount: number;
  /** 编辑态名单是否已读到（读失败时不能拿"0 位"当真的空名单） */
  targetsLoaded: boolean;
}

/** 邀请奖励一句话：`+7 天` / `+20 GB` / `无奖励` */
export function referralRewardText(type: string | null, value: number | null): string {
  if (type === "gb") return `+${value ?? 0} GB`;
  if (type === "days") return `+${value ?? 0} 天`;
  return "无奖励";
}

/** 礼包奖励一句话：`+7 天 · +20 GB`（列表、摘要共用口径） */
export function giftRewardsText(rewards: { days: number; gb: number }): string {
  const parts: string[] = [];
  if (rewards.days > 0) parts.push(`+${rewards.days} 天`);
  if (rewards.gb > 0) parts.push(`+${rewards.gb} GB`);
  return parts.join(" · ") || "空礼包";
}

/** 顶部摘要：券 `人群 · 力度 · 送达 · 有效期`；礼包 `人群 · 奖励 · 怎么领 · 有效期` */
export function summaryLine(draft: PromotionDraft, state: PromotionFormState): string {
  if (draft.kind === "gift") {
    return [
      audienceText(draft, state.targetCount),
      giftRewardsText(draft.rewards),
      draft.visible ? "货架领取" : "凭码兑换",
      windowText(draft),
    ].join(" · ");
  }
  if (draft.kind === "referral") {
    return [
      `被邀请人首单券 ${benefitText(draft)}`,
      `邀请人礼包 ${referralRewardText(draft.referrer_reward_type, draft.referrer_reward_value)}`,
    ].join(" · ");
  }
  return [
    audienceText(draft, state.targetCount),
    benefitText(draft),
    draft.auto_apply ? "自动展示" : "凭码使用",
    windowText(draft),
  ].join(" · ");
}

/**
 * 人群选项：优惠券 / 礼包都支持「指定客户」；邀请只认新客（靠关系，不投放码）。
 * 旧数据若已是别的取值，临时保留它，避免下拉框显示空白。
 */
export function audienceOptionsFor(
  kind: PromotionKind,
  current?: Audience,
): AudienceOption[] {
  if (kind === "referral") {
    return AUDIENCE_OPTIONS.filter((option) => option.value === "new" || option.value === current);
  }
  if (kind === "gift") {
    // 礼包只加在已有订阅上：新客没有订阅，选了也没人能领。旧数据保留当前值，方便改。
    return AUDIENCE_OPTIONS.filter((option) => option.value !== "new" || option.value === current);
  }
  return AUDIENCE_OPTIONS;
}

export interface TargetCustomer {
  id: number;
  email: string;
  display_name: string | null;
}

/** 客户搜索（邮箱 / 名称，大小写不敏感） */
export function filterCustomers<T extends TargetCustomer>(list: T[], keyword: string): T[] {
  const key = keyword.trim().toLowerCase();
  if (!key) return list;
  return list.filter(
    (c) => c.email.toLowerCase().includes(key) || (c.display_name ?? "").toLowerCase().includes(key),
  );
}

export interface PromotionFieldErrors {
  name?: string;
  audience?: string;
  badge_label?: string;
  benefit_value?: string;
  min_subtotal_minor?: string;
  audience_days?: string;
  ends_at?: string;
  limit_plan_kinds?: string;
  limit_plan_ids?: string;
  targets?: string;
}

export const FIELD_LABELS: Record<keyof PromotionFieldErrors, string> = {
  name: "名称",
  audience: "人群",
  badge_label: "角标文案",
  benefit_value: "优惠力度",
  min_subtotal_minor: "最低消费",
  audience_days: "到期天数",
  ends_at: "有效期",
  limit_plan_kinds: "适用类型",
  limit_plan_ids: "指定套餐",
  targets: "客户名单",
};

/**
 * 保存前校验。
 *
 * 优惠券名称可以留空（保存时由 `derivedName` / `derivedBadge` 兜底）；
 * 礼包名称是用户可见的，邀请名称也是用户可见的，必须填。
 */
export function validatePromotionDraft(
  draft: PromotionDraft,
  state: PromotionFormState,
): PromotionFieldErrors {
  const errors: PromotionFieldErrors = {};

  if (draft.kind !== "coupon" && !draft.name.trim()) {
    errors.name = "名称必填";
  }
  if (draft.kind === "gift" && draft.audience === "new") {
    errors.audience = "礼包只加在已有订阅上：新客没有订阅，领不了";
  }

  if (draft.kind === "referral") {
    if (!(draft.badge_label ?? "").trim()) {
      errors.badge_label = "填一句被邀请人能看懂的优惠文案，如「邀请好友首单减 5 元」";
    }
    if (draft.benefit_type === "percent") {
      if (!(draft.benefit_value >= 1 && draft.benefit_value <= 100)) {
        errors.benefit_value = "折扣要在 1–100 之间（表示减掉的百分比）";
      }
    } else if (!(draft.benefit_value > 0)) {
      errors.benefit_value = "首单优惠金额要大于 0";
    }
    return errors;
  }

  if (draft.kind === "gift") return errors;

  if (draft.benefit_type === "percent") {
    if (!(draft.benefit_value >= 1 && draft.benefit_value <= 100)) {
      errors.benefit_value = "折扣要在 1–100 之间（表示减掉的百分比）";
    }
  } else if (!(draft.benefit_value > 0)) {
    errors.benefit_value = "优惠金额要大于 0";
  }

  if (draft.min_subtotal_minor < 0) errors.min_subtotal_minor = "最低消费不能是负数";

  if (draft.audience === "expiring") {
    const days = draft.audience_days;
    if (days === null || !Number.isInteger(days) || days < 1 || days > 90) {
      errors.audience_days = "填 1–90 天（到期前多少天内可用）";
    }
  }

  if (draft.starts_at && draft.ends_at) {
    const start = Date.parse(draft.starts_at);
    const end = Date.parse(draft.ends_at);
    if (Number.isFinite(start) && Number.isFinite(end) && end <= start) {
      errors.ends_at = "结束时间要晚于开始时间";
    }
  }

  if (state.scopeMode === "kinds" && draft.limit_plan_kinds.length === 0) {
    errors.limit_plan_kinds = "至少勾选一种套餐类型，否则等于全部套餐";
  }
  if (state.scopeMode === "plans" && draft.limit_plan_ids.length === 0) {
    errors.limit_plan_ids = "至少选一个套餐，否则等于全部套餐";
  }

  if (draft.audience === "specific") {
    if (!state.targetsLoaded) {
      errors.targets = "名单还没读到，刷新后再试";
    } else if (state.targetCount < 1) {
      errors.targets = "至少选一位客户，否则这条券没人能看到或使用";
    }
  }

  return errors;
}
