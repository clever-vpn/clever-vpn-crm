/**
 * 营销活动页面路由：优惠券 / 礼包 / 邀请返利各四入口（列表 / 新建 / 详情 / 编辑）。
 * 纯模块，不依赖 window。
 */
import { describe, expect, it } from "vitest";

import {
  parsePromotionRoute,
  promotionDetailPath,
  promotionEditPath,
  promotionListPath,
  promotionNewPath,
} from "../../web/src/promotion-route";

describe("parsePromotionRoute", () => {
  it("三种活动的列表（含尾斜杠）", () => {
    expect(parsePromotionRoute("/marketing/coupons")).toEqual({ kind: "coupon", mode: "list" });
    expect(parsePromotionRoute("/marketing/gifts/")).toEqual({ kind: "gift", mode: "list" });
    expect(parsePromotionRoute("/marketing/referrals")).toEqual({
      kind: "referral",
      mode: "list",
    });
  });

  it("新建", () => {
    expect(parsePromotionRoute("/marketing/coupons/new")).toEqual({
      kind: "coupon",
      mode: "new",
    });
    expect(parsePromotionRoute("/marketing/gifts/new")).toEqual({ kind: "gift", mode: "new" });
  });

  it("详情：发布后的活动进这里（规则只读 + 券码）", () => {
    expect(parsePromotionRoute("/marketing/coupons/12")).toEqual({
      kind: "coupon",
      mode: "detail",
      id: 12,
    });
    expect(parsePromotionRoute("/marketing/gifts/0")).toBeNull();
    expect(parsePromotionRoute("/marketing/coupons/abc")).toBeNull();
  });

  it("编辑", () => {
    expect(parsePromotionRoute("/marketing/coupons/12/edit")).toEqual({
      kind: "coupon",
      mode: "edit",
      id: 12,
    });
    expect(parsePromotionRoute("/marketing/referrals/3/edit")).toEqual({
      kind: "referral",
      mode: "edit",
      id: 3,
    });
  });

  it("非法 ID / 非营销路径 / 其它营销页 → null", () => {
    expect(parsePromotionRoute("/marketing/coupons/0/edit")).toBeNull();
    expect(parsePromotionRoute("/marketing/coupons/abc/edit")).toBeNull();
    expect(parsePromotionRoute("/marketing/overview")).toBeNull();
    expect(parsePromotionRoute("/marketing/report")).toBeNull();
  });
});

describe("路径 helper", () => {
  it("列表 / 新建 / 详情 / 编辑", () => {
    expect(promotionListPath("gift")).toBe("/marketing/gifts");
    expect(promotionNewPath("referral")).toBe("/marketing/referrals/new");
    expect(promotionDetailPath("coupon", 42)).toBe("/marketing/coupons/42");
    expect(promotionEditPath("coupon", 42)).toBe("/marketing/coupons/42/edit");
  });
});
