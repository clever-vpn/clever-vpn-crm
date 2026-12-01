/**
 * 列表 / 详情共用的入口判断。
 *
 * 礼包只有两类：
 *   - 无码：上货架，`visible=1`；永远没有券码。
 *   - 有码：不上架，`visible=0`；发布后凭码兑换，0 个码也有券码页签。
 *
 * 优惠券对应：
 *   - 自动展示：`auto_apply=1`；没有券码。
 *   - 凭码使用：`auto_apply=0`；发布后凭码，0 个码也有券码页签。
 *
 * 两类都遵循：草稿只看规则；发布后"码"才是日常入口。
 */
import type { PromotionKind, PromotionStatus } from "../../promotion-types";

interface EntryFacts {
  kind: PromotionKind;
  status: PromotionStatus;
  auto_apply: boolean;
  visible: boolean;
}

/** 礼包：有码（不上架）；券：凭码使用 */
export function canHaveCodes(p: EntryFacts): boolean {
  if (p.kind === "gift") return !p.visible;
  if (p.kind === "coupon") return !p.auto_apply;
  return false;
}

/** 发布后以码为主入口：凭码券、有码礼包 */
export function isCodePrimary(p: EntryFacts): boolean {
  return p.status !== "draft" && canHaveCodes(p);
}

export type DetailTab = "codes" | "rule" | "referrals";

/** 详情默认页签：有码看券码；已发布邀请看邀请效果；其余看规则 */
export function defaultDetailTab(p: EntryFacts): DetailTab {
  if (p.kind === "referral") return p.status === "draft" ? "rule" : "referrals";
  return isCodePrimary(p) ? "codes" : "rule";
}

/** 列表动作：有码 管理码；已发布邀请 查看效果；其余 查看 */
export function primaryActionLabel(p: EntryFacts): "管理码" | "查看效果" | "查看" {
  if (p.kind === "referral") return p.status === "draft" ? "查看" : "查看效果";
  return isCodePrimary(p) ? "管理码" : "查看";
}

/**
 * 角标展示文案。
 * 礼包货架卡片用 `badge_label` 原文；券用包含人群前缀的 `badge_label_full`。
 */
export function shelfBadge(p: {
  kind: PromotionKind;
  badge_label: string | null;
  badge_label_full: string | null;
}): string | null {
  return p.kind === "gift" ? p.badge_label : p.badge_label_full;
}
