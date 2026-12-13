/**
 * 应用页「使用指南」的文案回归。
 *
 * 这一页的"行为"就是那几句话，所以测试钉的是**不能退化的约束**，不是措辞：
 *   1. 标题说清"新建 App 需要绑定 GitHub 账号"——旧的「连接 App」对租户是空话；
 *   2. 三步齐全、安装页只标三处（账号 / 范围 / 页底绿色按钮）；
 *   3. **不能给 GitHub 安装页直链**：安装回调要校验一次性 state cookie，
 *      从 GitHub 直接装会撞「这次安装不是从刚才那一步发起的」（app-studio `bind/index.ts`）；
 *   4. 不出现实现词（`ui-rules.md` §4 术语表）——租户不需要知道 Git 的概念。
 */
import { describe, expect, it } from "vitest";

import {
  GITHUB_SIGNUP_URL,
  GUIDE_FAQ,
  GUIDE_LEAD,
  GUIDE_SIGNUP_LABEL,
  GUIDE_STEP1_TEXT,
  GUIDE_STEP1_TITLE,
  GUIDE_STEP2_TEXT,
  GUIDE_STEP2_TITLE,
  GUIDE_STEP3_TEXT,
  GUIDE_STEP3_TITLE,
  GUIDE_TITLE,
  INSTALL_CALLOUTS,
} from "../../web/src/pages/app-guide";

const ALL_TEXT = [
  GUIDE_TITLE,
  GUIDE_LEAD,
  GUIDE_STEP1_TITLE,
  GUIDE_STEP1_TEXT,
  GUIDE_SIGNUP_LABEL,
  GUIDE_STEP2_TITLE,
  GUIDE_STEP2_TEXT,
  GUIDE_STEP3_TITLE,
  GUIDE_STEP3_TEXT,
  ...INSTALL_CALLOUTS.flatMap((c) => [c.where, c.text]),
  ...GUIDE_FAQ.flatMap((f) => [f.q, f.a]),
].join("\n");

describe("标题：说清要做的事", () => {
  it("保留「新建 App」和「GitHub」，不再用「连接 App」这种空话", () => {
    expect(GUIDE_TITLE).toContain("新建 App");
    expect(GUIDE_TITLE).toContain("GitHub");
    expect(ALL_TEXT).not.toContain("连接 App");
  });
});

describe("三步与安装页标注", () => {
  it("三步按顺序编号", () => {
    expect(GUIDE_STEP1_TITLE.startsWith("1.")).toBe(true);
    expect(GUIDE_STEP1_TITLE).toContain("登录");
    expect(GUIDE_STEP2_TITLE.startsWith("2.")).toBe(true);
    expect(GUIDE_STEP2_TITLE).toContain("安装");
    expect(GUIDE_STEP3_TITLE.startsWith("3.")).toBe(true);
    expect(GUIDE_STEP3_TITLE).toContain("设计器");
  });

  it("截图就是安装页，并说明账号那行会显示自己", () => {
    expect(GUIDE_STEP2_TEXT).toContain("安装页");
    expect(GUIDE_STEP2_TEXT).toContain("账号");
  });

  it("只标三处，编号 1/2/3", () => {
    expect(INSTALL_CALLOUTS.map((c) => c.no)).toEqual([1, 2, 3]);
    expect(INSTALL_CALLOUTS.every((c) => c.where.trim() && c.text.trim())).toBe(true);
    expect(ALL_TEXT).toContain("All repositories");
    expect(ALL_TEXT).toContain("Install");
  });
});

describe("入口约束", () => {
  it("只从面板「新建 App」进去装，不给 GitHub 安装页直链", () => {
    expect(ALL_TEXT).toContain("新建 App");
    expect(ALL_TEXT).not.toContain("installations/new");
    expect(JSON.stringify([GITHUB_SIGNUP_URL])).not.toContain("installations/new");
  });

  it("注册链接是 GitHub 官方注册页", () => {
    expect(GITHUB_SIGNUP_URL).toBe("https://github.com/signup");
  });
});

describe("术语", () => {
  it("不出现实现词", () => {
    for (const word of [
      "仓库",
      "分支",
      "PR",
      "Pull Request",
      "commit",
      "OAuth",
      "token",
      "scope",
      "CI",
      "merge",
      "fork",
    ]) {
      expect(ALL_TEXT, `文案里出现了实现词：${word}`).not.toContain(word);
    }
  });
});
