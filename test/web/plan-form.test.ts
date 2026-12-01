/**
 * 套餐表单纯逻辑：PlanView → 草稿、类型切换、校验、展示文案。
 *
 * 页面渲染不在这里测（没有 DOM 测试环境）；这里钉住的是"什么值会被送去服务端"。
 */
import { describe, expect, it } from "vitest";

import type { PlanDraft, PlanView } from "../../web/src/plan-types";
import {
  channelsFromSelection,
  draftForKind,
  draftFromPlan,
  emptyDraft,
  filterLines,
  normalizeDraft,
  planStatusOf,
  quotaLabel,
  selectedLineLabels,
  updateWebMethods,
  validityLabel,
  validatePlanDraft,
  yuanText,
} from "../../web/src/pages/plan-form";

const PLAN: PlanView = {
  plan_id: "p_monthly_100g",
  name: "月付 · 100GB",
  kind: "period",
  price_minor: 1500,
  currency: "CNY",
  licence_limit: 1,
  term_days: 30,
  monthly_quota_gb: 100,
  traffic_gb: null,
  validity_days: null,
  line_ids: [1, 2],
  speed: { up_mbps: 100, down_mbps: null },
  sales_channels: [{ channel: "web_checkout", methods: ["alipay", "wechat"] }],
  store_product_id: { apple: "apple.plan.1" },
  status: "active",
  visibility: "public",
  trial: false,
  sort_order: 3,
  retired_at: null,
};

const trafficDraft = (): PlanDraft => ({
  ...normalizeDraft(emptyDraft()),
  kind: "traffic",
  term_days: null,
  monthly_quota_gb: null,
  traffic_gb: 50,
  validity_days: 30,
});

describe("draftFromPlan", () => {
  it("映射全部字段，且数组/对象是拷贝", () => {
    const draft = draftFromPlan(PLAN);
    expect(draft).toMatchObject({
      id: "p_monthly_100g",
      name: "月付 · 100GB",
      kind: "period",
      price_minor: 1500,
      licence_limit: 1,
      term_days: 30,
      monthly_quota_gb: 100,
      line_ids: [1, 2],
      up_mbps: 100,
      down_mbps: null,
      visibility: "public",
      trial: false,
      sort_order: 3,
    });
    expect(draft.line_ids).not.toBe(PLAN.line_ids);
    expect(draft.sales_channels).not.toBe(PLAN.sales_channels);
    expect(draft.sales_channels[0]?.methods).not.toBe(PLAN.sales_channels[0]?.methods);
    expect(draft.store_product_id).not.toBe(PLAN.store_product_id);
  });

  it("sales_channels 为空 → 兜底网页支付宝", () => {
    const draft = draftFromPlan({ ...PLAN, sales_channels: [] });
    expect(draft.sales_channels).toEqual([{ channel: "web_checkout", methods: ["alipay"] }]);
  });

  it("speed 缺失 → null（不会 `undefined[0]`）", () => {
    const draft = draftFromPlan({ ...PLAN, speed: null });
    expect([draft.up_mbps, draft.down_mbps]).toEqual([null, null]);
  });
});

describe("normalizeDraft / draftForKind", () => {
  it("period 允许不限量：normalize 不把 null 额度补成默认值", () => {
    const next = normalizeDraft({
      ...emptyDraft(),
      monthly_quota_gb: null,
      traffic_gb: 50,
      validity_days: 10,
    });
    expect(next.monthly_quota_gb).toBeNull();
    expect(next.traffic_gb).toBeNull();
    expect(next.validity_days).toBeNull();
  });

  it("切到 traffic：清周期/额度，补流量，清有效期", () => {
    const next = draftForKind(emptyDraft(), "traffic");
    expect(next.kind).toBe("traffic");
    expect(next.term_days).toBeNull();
    expect(next.monthly_quota_gb).toBeNull();
    expect(next.traffic_gb).toBe(100);
    expect(next.validity_days).toBeNull();
  });

  it("traffic → addon：清掉有效期（否则服务端会拒）", () => {
    const next = draftForKind(trafficDraft(), "addon");
    expect(next.kind).toBe("addon");
    expect(next.validity_days).toBeNull();
    expect(next.traffic_gb).toBe(50);
  });

  it("切回 period：补周期/额度，清流量", () => {
    const next = draftForKind(trafficDraft(), "period");
    expect(next.term_days).toBe(30);
    expect(next.monthly_quota_gb).toBe(100);
    expect(next.traffic_gb).toBeNull();
  });

  it("切到非 period 时自动取消试用", () => {
    const next = draftForKind({ ...emptyDraft(), trial: true }, "traffic");
    expect(next.trial).toBe(false);
  });
});

describe("validatePlanDraft", () => {
  it("合法草稿没有错误", () => {
    expect(validatePlanDraft({ ...emptyDraft(), id: "p_30d", name: "月付" })).toEqual({});
  });

  it("ID 与名称必填、ID 必须是小写规则", () => {
    const empty = validatePlanDraft(emptyDraft());
    expect(empty.id).toBeTruthy();
    expect(empty.name).toBeTruthy();

    expect(
      validatePlanDraft({ ...emptyDraft(), id: "P_30D", name: "月付" }).id,
    ).toBeTruthy();
    expect(
      validatePlanDraft({ ...emptyDraft(), id: "a", name: "月付" }).id,
    ).toBeTruthy();
  });

  it("价格必须是非负整数分", () => {
    expect(
      validatePlanDraft({ ...emptyDraft(), id: "p_a", name: "月付", price_minor: -1 })
        .price_minor,
    ).toBeTruthy();
    expect(
      validatePlanDraft({ ...emptyDraft(), id: "p_a", name: "月付", price_minor: 1.5 })
        .price_minor,
    ).toBeTruthy();
  });

  it("period：周期与额度", () => {
    expect(
      validatePlanDraft({ ...emptyDraft(), id: "p_a", name: "月付", term_days: 0 }).term_days,
    ).toBeTruthy();
    expect(
      validatePlanDraft({ ...emptyDraft(), id: "p_a", name: "月付", monthly_quota_gb: 0 })
        .monthly_quota_gb,
    ).toBeTruthy();
    // 不限量（null）是合法的
    expect(
      validatePlanDraft({ ...emptyDraft(), id: "p_a", name: "月付", monthly_quota_gb: null }),
    ).toEqual({});
  });

  it("traffic / addon：流量必填，addon 不能有有效期", () => {
    const traffic = validatePlanDraft({
      ...trafficDraft(),
      id: "p_t",
      name: "流量包",
      traffic_gb: null,
    });
    expect(traffic.traffic_gb).toBeTruthy();

    const addon = validatePlanDraft({
      ...trafficDraft(),
      id: "p_add",
      name: "加购包",
      kind: "addon",
    });
    expect(addon.validity_days).toBeTruthy();
  });

  it("试用必须是周期套餐", () => {
    const errors = validatePlanDraft({ ...trafficDraft(), id: "p_t", name: "流量包", trial: true });
    expect(errors.trial).toBeTruthy();
  });
});

describe("展示文案", () => {
  it("状态中文 + 未知状态原样返回", () => {
    expect(planStatusOf("draft").text).toBe("草稿");
    expect(planStatusOf("active").text).toBe("在售");
    expect(planStatusOf("retired").text).toBe("已下架");
    expect(planStatusOf("weird").text).toBe("weird");
  });

  it("额度 / 有效期 / 金额", () => {
    expect(quotaLabel({ kind: "period", monthly_quota_gb: null, traffic_gb: null })).toBe("不限量");
    expect(quotaLabel({ kind: "period", monthly_quota_gb: 100, traffic_gb: null })).toBe(
      "100 GB/月",
    );
    expect(quotaLabel({ kind: "traffic", monthly_quota_gb: null, traffic_gb: 50 })).toBe("50 GB");

    expect(validityLabel({ kind: "period", term_days: 30, validity_days: null })).toBe("30 天");
    expect(validityLabel({ kind: "addon", term_days: null, validity_days: null })).toBe(
      "随主套餐",
    );
    expect(validityLabel({ kind: "traffic", term_days: null, validity_days: null })).toBe("永久");
    expect(validityLabel({ kind: "traffic", term_days: null, validity_days: 90 })).toBe("90 天");

    expect(yuanText(1500)).toBe("15.00");
    expect(yuanText(0)).toBe("0.00");
  });
});

describe("visibility 由试用推导", () => {
  it("试用 → hidden；普通 → public（不信任传入值）", () => {
    expect(normalizeDraft({ ...emptyDraft(), trial: true }).visibility).toBe("hidden");
    expect(normalizeDraft({ ...emptyDraft(), trial: false }).visibility).toBe("public");
    // 即使有人手动塞了 hidden，非试用也收敛为 public
    expect(
      normalizeDraft({ ...emptyDraft(), trial: false, visibility: "hidden" as "hidden" })
        .visibility,
    ).toBe("public");
  });

  it("切类型导致试用失效时，visibility 同步回到 public", () => {
    const trial = { ...emptyDraft(), trial: true, visibility: "hidden" as "hidden" };
    const next = normalizeDraft({
      ...trial,
      kind: "traffic",
      term_days: null,
      monthly_quota_gb: null,
      traffic_gb: 100,
    });
    expect(next.trial).toBe(false);
    expect(next.visibility).toBe("public");
  });
});

describe("线路选择纯函数", () => {
  const lines = [
    { id: 1, label: "香港 01" },
    { id: 2, label: "Japan 02" },
    { id: 30, label: null },
  ];

  it("filterLines：空关键词返回全部，按名称/ID 忽略大小写", () => {
    expect(filterLines(lines, "")).toEqual(lines);
    expect(filterLines(lines, "香港").map((l) => l.id)).toEqual([1]);
    expect(filterLines(lines, "japan").map((l) => l.id)).toEqual([2]);
    expect(filterLines(lines, "30").map((l) => l.id)).toEqual([30]);
    expect(filterLines(lines, "   ")).toEqual(lines);
    expect(filterLines(lines, "没有")).toEqual([]);
  });

  it("selectedLineLabels：保持顺序，缺失 id 显示为 线路 #id", () => {
    expect(selectedLineLabels(lines, [2, 99, 1])).toEqual(["Japan 02", "线路 #99", "香港 01"]);
    expect(selectedLineLabels(lines, [])).toEqual([]);
  });
});


describe("售卖渠道（可多选）", () => {
  it("channelsFromSelection：多选、按固定顺序、网页渠道带默认支付方式", () => {
    const channels = channelsFromSelection(emptyDraft(), ["apple_iap", "web_checkout"]);
    expect(channels).toEqual([
      { channel: "web_checkout", methods: ["alipay"] },
      { channel: "apple_iap" },
    ]);
  });

  it("channelsFromSelection：保留已有网页支付方式", () => {
    const draft = {
      ...emptyDraft(),
      sales_channels: [{ channel: "web_checkout" as const, methods: ["stripe"] }],
    };
    expect(channelsFromSelection(draft, ["google_play", "web_checkout"])).toEqual([
      { channel: "web_checkout", methods: ["stripe"] },
      { channel: "google_play" },
    ]);
  });

  it("updateWebMethods 只改网页渠道，商店渠道原样保留", () => {
    const draft = {
      ...emptyDraft(),
      sales_channels: [
        { channel: "web_checkout" as const, methods: ["alipay"] },
        { channel: "apple_iap" as const },
      ],
    };
    expect(updateWebMethods(draft, ["paypal"])).toEqual([
      { channel: "web_checkout", methods: ["paypal"] },
      { channel: "apple_iap" },
    ]);
  });

  it("校验：非试用至少一个渠道；商店渠道必须填商品 ID", () => {
    const base = { ...emptyDraft(), id: "p_a", name: "套餐" };
    expect(validatePlanDraft({ ...base, sales_channels: [] }).sales_channels).toBeTruthy();

    const apple = { ...base, sales_channels: [{ channel: "apple_iap" as const }] };
    expect(validatePlanDraft(apple).apple_product_id).toBeTruthy();
    expect(
      validatePlanDraft({ ...apple, store_product_id: { apple: "p.apple" } }).apple_product_id,
    ).toBeUndefined();

    const google = { ...base, sales_channels: [{ channel: "google_play" as const }] };
    expect(validatePlanDraft(google).google_product_id).toBeTruthy();
  });

  it("试用套餐不要求售卖渠道", () => {
    const trial = { ...emptyDraft(), id: "p_trial", name: "试用", trial: true, sales_channels: [] };
    expect(validatePlanDraft(trial)).toEqual({});
  });
});
