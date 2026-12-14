/**
 * 套餐表单的纯逻辑：默认草稿、PlanView → PlanDraft、类型切换归一化、校验、展示文案。
 *
 * 页面（列表/编辑）只做渲染与调用；这些函数不碰 DOM、不调接口，单测覆盖
 * （`test/web/plan-form.test.ts`）。规则以服务端 `src/plans/model.ts` 的
 * `validatePlan` 为准 —— 这里只提前拦住能一眼看出的错误，最终仍由服务端裁决。
 */
import type { PlanChannel, PlanDraft, PlanKind, PlanView } from "../plan-types";

/** 套餐类型（列表/表单共用） */
export const KINDS: { value: PlanKind; label: string; hint: string }[] = [
  { value: "period", label: "周期套餐", hint: "按月/年卖：有到期日，含每月额度" },
  { value: "traffic", label: "流量套餐", hint: "一次性买断：按 GB，可用完为止" },
  { value: "addon", label: "加购包", hint: "只能叠加在生效中的周期套餐上" },
];

/** 网页收银台能勾的支付方式（与 `payment_methods` 的 id 一一对应） */
export const WEB_METHODS = [
  { value: "alipay", label: "支付宝" },
  { value: "wechat", label: "微信支付" },
  { value: "stripe", label: "Stripe" },
  { value: "paypal", label: "PayPal" },
] as const;

/**
 * 售卖渠道可多选：同一个套餐可以同时在网页、App Store、Google Play 卖。
 * 顺序固定，保证提交给服务端的数组稳定。
 */
export const SALES_CHANNEL_OPTIONS: { value: PlanChannel["channel"]; label: string }[] = [
  { value: "web_checkout", label: "网页收银台" },
  { value: "apple_iap", label: "App Store 内购" },
  { value: "google_play", label: "Google Play 内购" },
];

/** 勾选渠道 → `sales_channels`（保留网页渠道已选的支付方式；新勾网页默认支付宝） */
export function channelsFromSelection(draft: PlanDraft, selected: string[]): PlanChannel[] {
  return SALES_CHANNEL_OPTIONS.filter((option) => selected.includes(option.value)).map((option) => {
    const existing = draft.sales_channels.find((channel) => channel.channel === option.value);
    if (existing) {
      return {
        channel: existing.channel,
        ...(existing.methods ? { methods: [...existing.methods] } : {}),
      };
    }
    return option.value === "web_checkout"
      ? { channel: "web_checkout", methods: ["alipay"] }
      : { channel: option.value };
  });
}

/** 只改网页渠道的支付方式，其它渠道原样保留 */
export function updateWebMethods(draft: PlanDraft, methods: string[]): PlanChannel[] {
  return draft.sales_channels.map((channel) =>
    channel.channel === "web_checkout" ? { channel: "web_checkout", methods } : channel,
  );
}

/** 与服务端 `src/plans/model.ts` 的 PLAN_ID_RE 一致：2–40 位小写字母/数字/_/- */
export const PLAN_ID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

/** 状态 → 中文 + Tag 颜色（后台不再显示 active/draft/retired 原文） */
export const PLAN_STATUS: Record<string, { color: string; text: string }> = {
  draft: { color: "gold", text: "草稿" },
  active: { color: "green", text: "在售" },
  retired: { color: "default", text: "已下架" },
};

export function planStatusOf(status: string): { color: string; text: string } {
  return PLAN_STATUS[status] ?? { color: "default", text: status };
}

export function yuanText(minor: number): string {
  return (minor / 100).toFixed(2);
}

export function quotaLabel(
  plan: Pick<PlanView, "kind" | "monthly_quota_gb" | "traffic_gb">,
): string {
  if (plan.kind === "period") {
    return plan.monthly_quota_gb === null ? "不限量" : `${plan.monthly_quota_gb} GB/月`;
  }
  return `${plan.traffic_gb ?? 0} GB`;
}

export function validityLabel(
  plan: Pick<PlanView, "kind" | "term_days" | "validity_days">,
): string {
  if (plan.kind === "period") return `${plan.term_days} 天`;
  if (plan.kind === "addon") return "随主套餐";
  return plan.validity_days === null ? "永久" : `${plan.validity_days} 天`;
}

export function emptyDraft(): PlanDraft {
  return {
    id: "",
    name: "",
    kind: "period",
    price_minor: 0,
    currency: "CNY",
    visibility: "public",
    licence_limit: 1,
    term_days: 30,
    monthly_quota_gb: 100,
    traffic_gb: null,
    validity_days: null,
    line_ids: [],
    up_mbps: null,
    down_mbps: null,
    sales_channels: [{ channel: "web_checkout", methods: ["alipay"] }],
    store_product_id: {},
    trial: false,
    sort_order: 0,
  };
}

/** PlanView → 可编辑草稿。字段缺失时给能用的默认值，避免一打开就 `undefined[0]` */
export function draftFromPlan(plan: PlanView): PlanDraft {
  const channels: PlanChannel[] =
    plan.sales_channels && plan.sales_channels.length > 0
      ? plan.sales_channels.map((channel) => ({
          ...channel,
          ...(channel.methods ? { methods: [...channel.methods] } : {}),
        }))
      : [{ channel: "web_checkout", methods: ["alipay"] }];

  return {
    id: plan.plan_id,
    name: plan.name,
    kind: plan.kind,
    price_minor: plan.price_minor,
    currency: plan.currency,
    licence_limit: plan.licence_limit,
    term_days: plan.term_days,
    monthly_quota_gb: plan.monthly_quota_gb,
    traffic_gb: plan.traffic_gb,
    validity_days: plan.validity_days,
    line_ids: [...plan.line_ids],
    up_mbps: plan.speed?.up_mbps ?? null,
    down_mbps: plan.speed?.down_mbps ?? null,
    sales_channels: channels,
    store_product_id: { ...plan.store_product_id },
    visibility: plan.visibility ?? "public",
    trial: plan.trial,
    sort_order: plan.sort_order,
  };
}

/**
 * 把与当前 kind 无关的字段清零，并推导 `visibility`。
 *
 * 保存前必须跑一遍：切换类型后留下的旧值会被服务端拒绝
 * （例如 traffic → addon 残留 validity_days）。注意 **period 的 monthly_quota_gb
 * 允许为 null（不限量）**，这里不能补默认值。
 *
 * `visibility` 不再是用户可选项：免费试用必须 hidden（服务端也强制），其余一律 public。
 */
export function normalizeDraft(draft: PlanDraft): PlanDraft {
  const next: PlanDraft = { ...draft };
  if (next.kind === "period") {
    next.traffic_gb = null;
    next.validity_days = null;
  } else if (next.kind === "traffic") {
    next.term_days = null;
    next.monthly_quota_gb = null;
  } else {
    next.term_days = null;
    next.monthly_quota_gb = null;
    next.validity_days = null;
  }
  // 试用必须是周期套餐（服务端硬规则）；切到其它类型时自动取消勾选
  if (next.kind !== "period") next.trial = false;
  next.visibility = next.trial ? "hidden" : "public";
  return next;
}

/** 用户切换类型时调用：先清互斥字段，再给新类型补能用的默认值 */
export function draftForKind(draft: PlanDraft, kind: PlanKind): PlanDraft {
  const next = normalizeDraft({ ...draft, kind });
  if (kind === "period") {
    next.term_days = draft.term_days ?? 30;
    next.monthly_quota_gb = draft.monthly_quota_gb ?? 100;
  } else if (next.traffic_gb === null) {
    next.traffic_gb = 100;
  }
  return next;
}

export interface PlanDraftErrors {
  id?: string;
  name?: string;
  price_minor?: string;
  term_days?: string;
  monthly_quota_gb?: string;
  traffic_gb?: string;
  validity_days?: string;
  trial?: string;
  sales_channels?: string;
  apple_product_id?: string;
  google_product_id?: string;
}

/** 保存前的本地校验；返回空对象 = 通过 */
export function validatePlanDraft(draft: PlanDraft): PlanDraftErrors {
  const errors: PlanDraftErrors = {};

  const id = draft.id.trim();
  if (!id) errors.id = "ID 必填";
  else if (!PLAN_ID_RE.test(id)) errors.id = "ID 只能用小写字母/数字/下划线/短横线，2–40 位";

  const name = draft.name.trim();
  if (!name) errors.name = "名称必填";
  else if (name.length > 60) errors.name = "名称不能超过 60 字";

  if (!Number.isInteger(draft.price_minor) || draft.price_minor < 0) {
    errors.price_minor = "价格必须是非负的金额（最多两位小数）";
  }

  if (draft.kind === "period") {
    if (
      draft.term_days === null ||
      !Number.isInteger(draft.term_days) ||
      draft.term_days < 1 ||
      draft.term_days > 3650
    ) {
      errors.term_days = "有效期必须是 1–3650 天";
    }
    if (draft.monthly_quota_gb !== null && !(draft.monthly_quota_gb > 0)) {
      errors.monthly_quota_gb = "月度额度必须大于 0（不限量请留空）";
    }
    if (draft.traffic_gb !== null) errors.traffic_gb = "周期套餐不要填流量";
  } else if (draft.kind === "traffic") {
    if (draft.traffic_gb === null || !(draft.traffic_gb > 0)) {
      errors.traffic_gb = "流量必须大于 0 GB";
    }
    if (draft.validity_days !== null && draft.validity_days < 1) {
      errors.validity_days = "有效期至少 1 天（永久请留空）";
    }
    if (draft.term_days !== null) errors.term_days = "流量套餐不要填有效期";
    if (draft.monthly_quota_gb !== null) errors.monthly_quota_gb = "流量套餐不要填月度额度";
  } else {
    if (draft.traffic_gb === null || !(draft.traffic_gb > 0)) {
      errors.traffic_gb = "流量必须大于 0 GB";
    }
    if (draft.validity_days !== null) errors.validity_days = "加购包跟随主套餐到期，不能单独设有效期";
    if (draft.term_days !== null) errors.term_days = "加购包不要填有效期";
    if (draft.monthly_quota_gb !== null) errors.monthly_quota_gb = "加购包不要填月度额度";
  }

  if (draft.trial && draft.kind !== "period") errors.trial = "试用套餐必须是周期套餐";

  // 售卖渠道可多选；试用套餐不售卖，不要求渠道
  if (!draft.trial) {
    if (draft.sales_channels.length === 0) errors.sales_channels = "至少选择一个售卖渠道";
    const channels = draft.sales_channels.map((channel) => channel.channel);
    if (channels.includes("apple_iap") && !(draft.store_product_id.apple ?? "").trim()) {
      errors.apple_product_id = "选了 App Store，必须填商品 ID";
    }
    if (channels.includes("google_play") && !(draft.store_product_id.google ?? "").trim()) {
      errors.google_product_id = "选了 Google Play，必须填商品 ID";
    }
  }

  return errors;
}

/** 线路选择用到的最小形状（`PlatformLine` 结构上兼容，方便单测） */
export interface LineLike {
  id: number;
  label: string | null;
}

/** 按名称或 ID 过滤线路；关键词为空 = 全部 */
export function filterLines<T extends LineLike>(lines: T[], keyword: string): T[] {
  const query = keyword.trim().toLowerCase();
  if (!query) return lines;
  return lines.filter(
    (line) =>
      (line.label ?? "").toLowerCase().includes(query) || String(line.id).includes(query),
  );
}

/** 已选线路的名字（缺失的按 `线路 #id` 展示，保持传入顺序） */
export function selectedLineLabels<T extends LineLike>(lines: T[], ids: number[]): string[] {
  return ids.map((id) => {
    const line = lines.find((item) => item.id === id);
    return line?.label ?? `线路 #${id}`;
  });
}
