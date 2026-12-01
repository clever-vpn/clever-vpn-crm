/**
 * 套餐的结构类型（纯类型模块）。
 *
 * 单独成文件的原因：`web/src/api.ts` 里有 `fetch/credentials` 这类**浏览器/Workers
 * 运行时**的写法，而 `test/web/*` 的纯逻辑单测跑在 Node（root tsconfig 没有 DOM lib）。
 * 把类型抽出来后，`plan-form.ts`、`plan-route.ts` 及其测试都不再拉进 `api.ts`。
 *
 * `api.ts` 仍然 re-export 这些类型，页面继续从 `../api` 取，调用侧不用改。
 */

export type PlanKind = "period" | "traffic" | "addon";
export type PlanStatus = "draft" | "active" | "retired";

export interface PlanChannel {
  channel: "web_checkout" | "apple_iap" | "google_play";
  methods?: string[];
}

/** 与 `clients.md` §2.4.7 的 Plan 结构一致；后台额外带 status 等字段 */
export interface PlanView {
  plan_id: string;
  name: string;
  kind: PlanKind;
  price_minor: number;
  currency: string;
  licence_limit: number;
  term_days: number | null;
  monthly_quota_gb: number | null;
  traffic_gb: number | null;
  validity_days: number | null;
  line_ids: number[];
  speed: { up_mbps: number | null; down_mbps: number | null } | null;
  sales_channels: PlanChannel[];
  store_product_id: { apple?: string; google?: string };
  status: PlanStatus;
  /**
   * public = 上架可见；hidden = 仅系统可用（免费试用套餐，不对外出售）。
   * 后台不再单独设置：由「免费试用」推导（trial ⇒ hidden，否则 public）。
   */
  visibility: "public" | "hidden";
  /** 免费试用套餐（全库最多一个）：0 元 + hidden，注册后自动开通，不能被购买 */
  trial: boolean;
  sort_order: number;
  retired_at: string | null;
}

/** 提交给 `/api/admin/plans` 的输入（服务端 `validatePlan` 会再校验一遍） */
export interface PlanDraft {
  id: string;
  name: string;
  kind: PlanKind;
  price_minor: number;
  currency: string;
  licence_limit: number;
  term_days: number | null;
  monthly_quota_gb: number | null;
  traffic_gb: number | null;
  validity_days: number | null;
  line_ids: number[];
  up_mbps: number | null;
  down_mbps: number | null;
  sales_channels: PlanChannel[];
  store_product_id: { apple?: string; google?: string };
  visibility: "public" | "hidden";
  /** 免费试用套餐：服务端会强制 price=0 + hidden + period */
  trial: boolean;
  sort_order: number;
}
