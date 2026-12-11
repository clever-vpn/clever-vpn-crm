/** 平台检查：CRM 发布与 studio check_draft 共用的唯一实现 */
import { describe, expect, it } from "vitest";

import { runChecks } from "../src/site/check.run.generated.mjs";
import { renderTemplate } from "../src/site/render.mjs";
import { siteCapabilities } from "../src/site/meta";
import { SITE_LIMITS } from "../src/site/limits";

const caps = [{ path: "site.name", kind: "text", label: "站点名" }];
const limits = SITE_LIMITS;

const page = (body: string, head = '<title>t</title><meta name="viewport" content="width=device-width">') =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

const check = (files: Record<string, string>, scope?: Record<string, unknown>) =>
  runChecks(
    {
      files,
      blobs: [],
      caps: caps as never,
      limits,
      ...(scope ? { scope } : {}),
    },
    renderTemplate,
  );

describe("runChecks（平台检查唯一实现）", () => {
  it("合法页面 + 合成 scope 渲染通过", () => {
    const result = check({ "index.html": page("<h1>{{site.name}}</h1>") });
    expect(result.issues.filter((i) => i.severity === "hard")).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it("缺 doctype/title/viewport、死链、写死金额都是 hard", () => {
    const result = check({
      "index.html": `<html><head></head><body><a href="nope.html">x</a><p>¥12</p></body></html>`,
    });
    const codes = result.issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["no_doctype", "no_title", "no_viewport", "dead_link", "hardcoded_price"]));
    expect(result.passed).toBe(false);
  });

  it("契约外字段与渲染后缺失都会拦", () => {
    const result = check({ "index.html": page("<p>{{site.nope}}</p>") });
    const codes = result.issues.map((i) => i.code);
    expect(codes).toContain("unknown_path");
    expect(codes).toContain("render_missing");
  });

  it("真实 scope 下渲染通过（发布路径）", () => {
    const result = check({ "index.html": page("<h1>{{site.name}}</h1>") }, { site: { name: "Acme" } });
    expect(result.issues.filter((i) => i.code === "render_missing")).toEqual([]);
  });

  it("保留路径（运行期才有值）不误报 render_missing", () => {
    const result = check({ "index.html": page("<p>{{plans.anything}}</p>") });
    expect(result.issues.some((i) => i.code === "render_missing")).toBe(false);
  });

  it("与 siteCapabilities/limits 同源可直接消费", () => {
    const result = runChecks(
      { files: { "index.html": page("<h1>{{site.name}}</h1>") }, blobs: [], caps: siteCapabilities() as never, limits: SITE_LIMITS },
      renderTemplate,
    );
    expect(result.passed).toBe(true);
  });
});
