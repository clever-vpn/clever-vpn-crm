/**
 * 列表/详情入口：礼包两类（无码上架 / 有码凭码）+ 券的自动/凭码。
 *
 * 规则很简单：
 *   - 有码（凭码券、有码礼包）发布后以券码为主入口；
 *   - 无码（自动券、无码礼包、邀请）看规则；
 *   - 草稿永远先看规则。
 */
import { describe, expect, it } from "vitest";

import {
  canHaveCodes,
  defaultDetailTab,
  isCodePrimary,
  primaryActionLabel,
  shelfBadge,
} from "../../web/src/pages/promotion/entry";

import type { PromotionKind, PromotionStatus } from "../../web/src/promotion-types";

const entry = (over: {
  kind: PromotionKind;
  status?: PromotionStatus;
  auto_apply?: boolean;
  visible?: boolean;
}) => ({
  kind: over.kind,
  status: over.status ?? ("active" as PromotionStatus),
  auto_apply: over.auto_apply ?? false,
  visible: over.visible ?? true,
});

describe("有码 / 无码", () => {
  it("凭码券、有码礼包有券码；自动券、无码礼包、邀请没有", () => {
    expect(canHaveCodes(entry({ kind: "coupon", auto_apply: false }))).toBe(true);
    expect(canHaveCodes(entry({ kind: "coupon", auto_apply: true }))).toBe(false);
    expect(canHaveCodes(entry({ kind: "gift", visible: false }))).toBe(true);
    expect(canHaveCodes(entry({ kind: "gift", visible: true }))).toBe(false);
    expect(canHaveCodes(entry({ kind: "referral" }))).toBe(false);
  });

  it("发布后才以码为主；草稿先看规则", () => {
    expect(
      isCodePrimary(entry({ kind: "coupon", auto_apply: false, status: "draft" })),
    ).toBe(false);
    expect(isCodePrimary(entry({ kind: "coupon", auto_apply: false }))).toBe(true);
    expect(isCodePrimary(entry({ kind: "gift", visible: false, status: "draft" }))).toBe(false);
    expect(isCodePrimary(entry({ kind: "gift", visible: false }))).toBe(true);
    expect(isCodePrimary(entry({ kind: "gift", visible: true }))).toBe(false);
  });
});

describe("列表动作 / 默认页签", () => {
  it("有码 = 管理码 + 券码；无码 / 草稿 / 邀请 = 查看 + 规则", () => {
    const cases = [
      ["凭码券", entry({ kind: "coupon", auto_apply: false }), "管理码", "codes"],
      ["自动券", entry({ kind: "coupon", auto_apply: true }), "查看", "rule"],
      ["有码礼包", entry({ kind: "gift", visible: false }), "管理码", "codes"],
      ["无码礼包", entry({ kind: "gift", visible: true }), "查看", "rule"],
      ["草稿凭码券", entry({ kind: "coupon", auto_apply: false, status: "draft" }), "查看", "rule"],
      ["草稿邀请", entry({ kind: "referral", status: "draft" }), "查看", "rule"],
      ["已发布邀请", entry({ kind: "referral" }), "查看效果", "referrals"],
      ["已结束邀请", entry({ kind: "referral", status: "ended" }), "查看效果", "referrals"],
    ] as const;
    for (const [, facts, action, tab] of cases) {
      expect(primaryActionLabel(facts)).toBe(action);
      expect(defaultDetailTab(facts)).toBe(tab);
    }
  });
});

describe("角标", () => {
  it("礼包用原文（货架/快照），券用带人群前缀的完整文案", () => {
    expect(
      shelfBadge({ kind: "gift", badge_label: "加送 7 天", badge_label_full: "限续费用户 · 加送 7 天" }),
    ).toBe("加送 7 天");
    expect(
      shelfBadge({ kind: "coupon", badge_label: "立减 3 元", badge_label_full: "限新用户 · 立减 3 元" }),
    ).toBe("限新用户 · 立减 3 元");
    expect(shelfBadge({ kind: "gift", badge_label: null, badge_label_full: null })).toBeNull();
  });
});
