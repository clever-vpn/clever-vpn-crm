/**
 * 公开页账号入口：模板自己根据 `SiteCrm.me()` 选择显示哪条链接。
 *
 * SDK 只提供登录态，不知道菜单长什么样；这个脚本也不碰凭证或跳转，
 * 只切换 `data-account-view` 对应链接的 hidden。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

import { describe, expect, it } from "vitest";

const SCRIPT = readFileSync(
  resolve(process.cwd(), "site-template", "account-nav.js"),
  "utf8",
);

type Link = {
  view: "in" | "out";
  hidden: boolean;
  getAttribute: (name: string) => string | null;
};

function makeLinks(): Link[] {
  return (["out", "in"] as const).map((view) => ({
    view,
    hidden: true,
    getAttribute: (name: string) => (name === "data-account-view" ? view : null),
  }));
}

function mount(me: () => Promise<unknown>): Link[] {
  const links = makeLinks();
  const win: Record<string, unknown> = {
    SiteCrm: { me },
    document: {
      querySelectorAll: (selector: string) => {
        expect(selector).toBe("[data-account-view]");
        return links;
      },
    },
  };
  win.window = win;
  vm.runInNewContext(SCRIPT, win);
  return links;
}

const tick = () => new Promise((done) => setTimeout(done, 0));
const shown = (links: Link[]) => links.filter((link) => !link.hidden).map((link) => link.view);

describe("公开页账号入口", () => {
  it("语法合法", () => {
    expect(() => new vm.Script(SCRIPT)).not.toThrow();
  });

  it("登录态确认前两条都不可见，没有可点的错误入口", async () => {
    let resolveMe: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => { resolveMe = resolve; });
    const links = mount(() => pending);

    expect(shown(links)).toEqual([]);
    resolveMe({ user: { email: "a@b.c" } });
    await tick();
    expect(shown(links)).toEqual(["in"]);
  });

  it("没有会话时只显示登录入口", async () => {
    const links = mount(() => Promise.resolve(null));
    await tick();
    expect(shown(links)).toEqual(["out"]);
  });

  it("有会话时只显示账号入口", async () => {
    const links = mount(() => Promise.resolve({ user: { email: "a@b.c" } }));
    await tick();
    expect(shown(links)).toEqual(["in"]);
  });

  it("请求失败时保留账号入口，不误显示为退出登录", async () => {
    const links = mount(() => Promise.reject(new Error("network")));
    await tick();
    expect(shown(links)).toEqual(["in"]);
  });
});
