/**
 * 促销表单纯逻辑：默认草稿、规则级送达方式、范围模式、派生文案、校验。
 *
 * 礼包只有两类：无码（上货架）/ 有码（凭码不上架）；码的批次参数在券码页。
 */
import { describe, expect, it } from "vitest";

import {
  RULE_DELIVERY_OPTIONS,
  applyPlanScope,
  audienceOptionsFor,
  audienceText,
  badgePreview,
  benefitText,
  derivedBadge,
  derivedName,
  emptyDraft,
  filterCustomers,
  planScopeOf,
  ruleDeliveryOf,
  summaryLine,
  validatePromotionDraft,
  windowText,
  yuanText,
} from "../../web/src/pages/promotion/promotion-form";

import type { PromotionFormState } from "../../web/src/pages/promotion/promotion-form";

const state = (over: Partial<PromotionFormState> = {}): PromotionFormState => ({
  scopeMode: "all",
  targetCount: 0,
  targetsLoaded: true,
  ...over,
});

describe("emptyDraft", () => {
  it("优惠券默认自动展示、可留空名称与角标", () => {
    const draft = emptyDraft("coupon");
    expect(draft).toMatchObject({
      kind: "coupon",
      auto_apply: true,
      name: "",
      badge_label: "",
      audience: "all",
      benefit_type: "amount",
      benefit_value: 300,
      min_subtotal_minor: 0,
      cooldown_hours: null,
      max_uses: null,
      rewards: { days: 0, gb: 0 },
    });
  });

  it("礼包默认无码、所有人、不发收据邮件；邀请默认首单优惠券 + 推荐人礼包", () => {
    const gift = emptyDraft("gift");
    expect(gift.auto_apply).toBe(false);
    expect(gift.visible).toBe(true);
    expect(gift.audience).toBe("all");
    expect(gift.notify).toBe(false);
    const referral = emptyDraft("referral");
    expect(referral.auto_apply).toBe(false);
    expect(referral.audience).toBe("new");
    expect(referral.benefit_value).toBe(300);
    expect(referral.referrer_reward_type).toBe("days");
    expect(referral.referrer_reward_value).toBe(7);
    expect(referral.referee_reward_type).toBeNull();
  });
});

describe("规则级送达方式", () => {
  it("只有自动展示 / 凭码使用两种", () => {
    expect(RULE_DELIVERY_OPTIONS.map((option) => option.value)).toEqual(["auto", "code"]);
    expect(ruleDeliveryOf({ auto_apply: true })).toBe("auto");
    expect(ruleDeliveryOf({ auto_apply: false })).toBe("code");
  });
});

describe("派生文案", () => {
  it("金额去 .00，百分比写减多少", () => {
    expect(yuanText(300)).toBe("¥3");
    expect(yuanText(350)).toBe("¥3.50");
    expect(benefitText({ benefit_type: "amount", benefit_value: 300 })).toBe("立减 ¥3");
    expect(benefitText({ benefit_type: "amount", benefit_value: 350 })).toBe("立减 ¥3.50");
    expect(benefitText({ benefit_type: "percent", benefit_value: 20 })).toBe("减 20%");
  });

  it("名称 = 人群 · 力度，且截到 60 字", () => {
    const draft = { ...emptyDraft("coupon"), audience: "new" as const };
    expect(derivedName(draft)).toBe("新客 · 立减 ¥3");
    const long = { ...draft, badge_label: "x".repeat(80) };
    expect(derivedName(long).length).toBeLessThanOrEqual(60);
  });

  it("角标：手填优先；留空用力度兜底；前缀由人群决定", () => {
    const base = emptyDraft("coupon");
    expect(derivedBadge(base)).toBe("立减 ¥3");
    expect(derivedBadge({ ...base, badge_label: "首单立减 ¥5" })).toBe("首单立减 ¥5");

    expect(badgePreview(base)).toBe("立减 ¥3");
    expect(badgePreview({ ...base, audience: "new" })).toBe("限新用户 · 立减 ¥3");
    expect(badgePreview({ ...base, audience: "expiring", audience_days: 7 })).toBe(
      "限7天内到期 · 立减 ¥3",
    );
    expect(badgePreview({ ...base, audience: "specific" })).toBe("仅限指定用户 · 立减 ¥3");
  });
});

describe("适用范围", () => {
  it("两者都有时按「指定套餐」显示（旧数据）", () => {
    expect(planScopeOf({ limit_plan_kinds: ["period"], limit_plan_ids: ["p_1"] }).mode).toBe(
      "plans",
    );
    expect(planScopeOf({ limit_plan_kinds: ["period"], limit_plan_ids: [] }).mode).toBe("kinds");
    expect(planScopeOf({ limit_plan_kinds: [], limit_plan_ids: [] }).mode).toBe("all");
  });

  it("切换模式时清掉另一边，不留下互相矛盾的组合", () => {
    expect(applyPlanScope("all")).toEqual({ limit_plan_kinds: [], limit_plan_ids: [] });
    expect(applyPlanScope("kinds", ["period", "addon"], ["p_1"])).toEqual({
      limit_plan_kinds: ["period", "addon"],
      limit_plan_ids: [],
    });
    expect(applyPlanScope("plans", ["period"], ["p_1"])).toEqual({
      limit_plan_kinds: [],
      limit_plan_ids: ["p_1"],
    });
  });
});

describe("人群选项与客户搜索", () => {
  it("优惠券 / 礼包都能选指定客户；礼包没有新客；邀请只有新客", () => {
    expect(audienceOptionsFor("coupon").some((o) => o.value === "specific")).toBe(true);
    expect(audienceOptionsFor("gift").some((o) => o.value === "specific")).toBe(true);
    expect(audienceOptionsFor("gift").some((o) => o.value === "new")).toBe(false);
    // 旧数据当前值是 new 时保留，否则下拉框会空白
    expect(audienceOptionsFor("gift", "new").some((o) => o.value === "new")).toBe(true);
    expect(audienceOptionsFor("referral").map((o) => o.value)).toEqual(["new"]);
  });

  it("客户搜索按邮箱 / 名称，大小写不敏感", () => {
    const list = [
      { id: 1, email: "A@x.com", display_name: "张三" },
      { id: 2, email: "b@y.com", display_name: null },
    ];
    expect(filterCustomers(list, "").length).toBe(2);
    expect(filterCustomers(list, "a@").map((c) => c.id)).toEqual([1]);
    expect(filterCustomers(list, "张").map((c) => c.id)).toEqual([1]);
    expect(filterCustomers(list, "Y.COM").map((c) => c.id)).toEqual([2]);
  });
});

describe("摘要与展示文案", () => {
  it("礼包摘要：人群 · 奖励 · 怎么领 · 有效期", () => {
    const gift = { ...emptyDraft("gift"), audience: "existing" as const };
    expect(summaryLine(gift, state())).toBe("老客 · +7 天 · 货架领取 · 长期");
    expect(summaryLine({ ...gift, visible: false }, state())).toBe(
      "老客 · +7 天 · 凭码兑换 · 长期",
    );
    expect(summaryLine({ ...gift, rewards: { days: 7, gb: 20 } }, state())).toContain("+7 天 · +20 GB");
  });

  it("邀请摘要：首单优惠 · 推荐人奖励", () => {
    const referral = { ...emptyDraft("referral"), badge_label: "邀请好友首单减 3 元" };
    expect(summaryLine(referral, state())).toBe("被邀请人首单券 立减 ¥3 · 邀请人礼包 +7 天");
  });

  it("人群 · 力度 · 送达 · 有效期", () => {
    const draft = emptyDraft("coupon");
    expect(summaryLine(draft, state())).toBe("所有人 · 立减 ¥3 · 自动展示 · 长期");
    expect(summaryLine({ ...draft, auto_apply: false }, state())).toContain("凭码使用");
    expect(summaryLine({ ...draft, audience: "specific" }, state({ targetCount: 12 }))).toBe(
      "指定客户 12 位 · 立减 ¥3 · 自动展示 · 长期",
    );
  });

  it("有效期用本地日期显示（与表单输入同一时区）", () => {
    const end = new Date(2026, 11, 31, 23, 0).toISOString();
    expect(windowText({ starts_at: null, ends_at: end })).toContain("至 12-31");
  });

  it("人群一句话：指定客户带人数，快到期带天数", () => {
    expect(audienceText({ audience: "specific", audience_days: null }, 3)).toBe("指定客户 3 位");
    expect(audienceText({ audience: "expiring", audience_days: 7 })).toBe("快到期 7 天内");
    expect(audienceText({ audience: "all", audience_days: null })).toBe("所有人");
  });
});

describe("校验", () => {
  it("力度：立减必须 > 0，折扣 1–100", () => {
    const draft = emptyDraft("coupon");
    expect(validatePromotionDraft({ ...draft, benefit_value: 0 }, state()).benefit_value).toBeTruthy();
    expect(validatePromotionDraft({ ...draft, benefit_value: 300 }, state()).benefit_value).toBeUndefined();

    const percent = { ...draft, benefit_type: "percent" as const };
    expect(validatePromotionDraft({ ...percent, benefit_value: 0 }, state()).benefit_value).toBeTruthy();
    expect(validatePromotionDraft({ ...percent, benefit_value: 101 }, state()).benefit_value).toBeTruthy();
    expect(validatePromotionDraft({ ...percent, benefit_value: 20 }, state()).benefit_value).toBeUndefined();
  });

  it("快到期必须填 1–90 天", () => {
    const draft = { ...emptyDraft("coupon"), audience: "expiring" as const, audience_days: null };
    expect(validatePromotionDraft(draft, state()).audience_days).toBeTruthy();
    expect(validatePromotionDraft({ ...draft, audience_days: 0 }, state()).audience_days).toBeTruthy();
    expect(validatePromotionDraft({ ...draft, audience_days: 91 }, state()).audience_days).toBeTruthy();
    expect(validatePromotionDraft({ ...draft, audience_days: 7 }, state()).audience_days).toBeUndefined();
  });

  it("结束时间要晚于开始时间", () => {
    const start = new Date(2026, 11, 31, 23, 0).toISOString();
    const draft = { ...emptyDraft("coupon"), starts_at: start, ends_at: start };
    expect(validatePromotionDraft(draft, state()).ends_at).toBeTruthy();
  });

  it("范围模式选了却没选具体项：等于全部，要拦", () => {
    const draft = emptyDraft("coupon");
    expect(validatePromotionDraft(draft, state({ scopeMode: "kinds" })).limit_plan_kinds).toBeTruthy();
    expect(validatePromotionDraft(draft, state({ scopeMode: "plans" })).limit_plan_ids).toBeTruthy();
    expect(
      validatePromotionDraft({ ...draft, limit_plan_kinds: ["period"] }, state({ scopeMode: "kinds" }))
        .limit_plan_kinds,
    ).toBeUndefined();
  });

  it("指定客户必须至少一位；名单没读到时给另一句", () => {
    const draft = { ...emptyDraft("coupon"), audience: "specific" as const };
    expect(validatePromotionDraft(draft, state({ targetCount: 0 })).targets).toContain("至少");
    expect(
      validatePromotionDraft(draft, state({ targetCount: 0, targetsLoaded: false })).targets,
    ).toContain("刷新");
    expect(validatePromotionDraft(draft, state({ targetCount: 2 })).targets).toBeUndefined();
  });

  it("邀请：名称/角标/首单优惠必填，其他字段不再校验", () => {
    const referral = emptyDraft("referral");
    const missing = validatePromotionDraft(referral, state());
    expect(missing.name).toContain("必填");
    expect(missing.badge_label).toContain("文案");
    expect(missing.benefit_value).toBeUndefined();

    const valid = {
      ...referral,
      name: "邀请好友",
      badge_label: "邀请好友首单减 3 元",
    };
    expect(validatePromotionDraft(valid, state())).toEqual({});
    expect(
      validatePromotionDraft({ ...valid, benefit_value: 0 }, state()).benefit_value,
    ).toBeTruthy();
  });

  it("礼包名称必填；礼包不能用新客；券不校验名称", () => {
    const gift = emptyDraft("gift");
    expect(validatePromotionDraft(gift, state()).name).toContain("必填");
    expect(
      validatePromotionDraft({ ...gift, name: "回归礼", audience: "new" }, state()).audience,
    ).toContain("订阅");
    expect(
      validatePromotionDraft({ ...gift, name: "回归礼", audience: "all" }, state()),
    ).toEqual({});
    expect(validatePromotionDraft(emptyDraft("coupon"), state()).name).toBeUndefined();
  });
});
