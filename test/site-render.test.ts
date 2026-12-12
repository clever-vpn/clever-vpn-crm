import { describe, expect, it } from 'vitest';


describe("Zaraz 加载器（渲染时注入）", () => {
  it("开着才插，且只插一次", async () => {
    const { injectZaraz } = await import("../src/site/render-site");
    const html = "<!doctype html><html><head><title>t</title></head><body>x</body></html>";
    const on = injectZaraz(html, true);
    expect(on).toContain('<script src="/cdn-cgi/zaraz/i.js" referrerpolicy="origin"></script>');
    expect(on.indexOf("zaraz")).toBeLessThan(on.indexOf("</head>"));
    // 幂等：已经有一行就不再插
    expect(injectZaraz(on, true)).toBe(on);
    // 关着就一个字都不动
    expect(injectZaraz(html, false)).toBe(html);
  });

  it("没有 </head> 也不炸（兜底插在 <head> 后）", async () => {
    const { injectZaraz } = await import("../src/site/render-site");
    expect(injectZaraz("<html><head><title>t</title>", true)).toContain("zaraz");
  });

  it("缺省是关：只有显式 \"1\" 才插", async () => {
    const { injectZaraz } = await import("../src/site/render-site");
    // renderSite 里的判定是 `flat[path] === "1"`；这里钉住语义：未设置/0 → 不插
    const on = (v: string | undefined): boolean => v === "1";
    expect(on(undefined)).toBe(false);
    expect(on("0")).toBe(false);
    expect(on("1")).toBe(true);
    const html = "<html><head></head><body></body></html>";
    expect(injectZaraz(html, on(undefined))).toBe(html);
    expect(injectZaraz(html, on("1"))).toContain("cdn-cgi/zaraz/i.js");
  });

  it("internal 设置不算未使用（它本来就不该出现在页面里）", async () => {
    const { unusedOf } = await import("../src/site/render-site");
    const files = [{ path: "index.html", body: "<p>{{site.name}}</p>" }];
    const out = unusedOf(files, { "site.name": "x", "site.integrations.zaraz": "1" });
    expect(out).toEqual([]);
  });
});
