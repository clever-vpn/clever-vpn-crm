/**
 * 套餐页路由解析（纯模块，不依赖 window）。
 *
 * 钉住：列表 / 新建 / 编辑三个入口、ID 规则与编码，避免 Shell 把 URL 认错页。
 */
import { describe, expect, it } from "vitest";

import {
  PLAN_LIST_PATH,
  PLAN_NEW_PATH,
  parsePlanRoute,
  planEditPath,
} from "../../web/src/plan-route";

describe("parsePlanRoute", () => {
  it("列表：带不带尾斜杠都算", () => {
    expect(parsePlanRoute(PLAN_LIST_PATH)).toEqual({ kind: "list" });
    expect(parsePlanRoute(`${PLAN_LIST_PATH}/`)).toEqual({ kind: "list" });
  });

  it("新建", () => {
    expect(PLAN_NEW_PATH).toBe("/plans/new");
    expect(parsePlanRoute(PLAN_NEW_PATH)).toEqual({ kind: "new" });
  });

  it("编辑：合法 ID", () => {
    expect(parsePlanRoute("/plans/p_30d_100g/edit")).toEqual({
      kind: "edit",
      id: "p_30d_100g",
    });
    // "new" 本身也是合法 ID（/plans/new 是新建，/plans/new/edit 是编辑那个套餐）
    expect(parsePlanRoute("/plans/new/edit")).toEqual({ kind: "edit", id: "new" });
  });

  it("编辑：非法 ID / 结构不对 → null", () => {
    expect(parsePlanRoute("/plans/P_30D/edit")).toBeNull();
    expect(parsePlanRoute("/plans/a/edit")).toBeNull(); // 少于 2 位
    expect(parsePlanRoute("/plans/p_30d")).toBeNull();
    expect(parsePlanRoute("/plans/p_30d/edit/extra")).toBeNull();
    expect(parsePlanRoute("/plans/%E4%BD%A0/edit")).toBeNull(); // 非 ASCII
    expect(parsePlanRoute("/plans/%ZZ/edit")).toBeNull(); // 非法百分号编码
  });
});

describe("planEditPath", () => {
  it("拼编辑地址并编码 ID", () => {
    expect(planEditPath("p_30d_100g")).toBe("/plans/p_30d_100g/edit");
    expect(planEditPath("a b")).toBe("/plans/a%20b/edit");
  });
});
