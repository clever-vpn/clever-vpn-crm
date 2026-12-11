/**
 * `GET /api/site/meta` 的**路由**行为（不是纯函数的部分）。
 *
 * 纯函数那部分（字段清单、引擎哈希、保留路径）在 `test/site-meta.test.ts`；
 * 这里只锁三件只有真跑 Worker 才知道的事：
 *
 *   1. 它**不需要鉴权**、也**不碰库** —— 平台能力的广告，不含租户数据；
 *   2. 只接受 GET；
 *   3. 响应形状就是契约里那三个字段（studio 按这个形状写代码）。
 */
import { exports as rawExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const BASE = "https://t-beta.clever-panel.win";

const worker = rawExports as unknown as {
  default: { fetch(request: Request): Promise<Response> };
};

const call = (path: string, init: RequestInit = {}) =>
  worker.default.fetch(new Request(`${BASE}${path}`, init));

describe("GET /api/site/meta", () => {
  it("匿名可读（studio 拿它注入规则、生成设置面板）", async () => {
    const res = await call("/api/site/meta");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      api_version: number;
      check_id: string;
      contract: number;
      engine: string;
      guidance_id: string;
      sdk_version: string;
      capabilities: { path: string; kind: string; label: string }[];
      palettes: { id: string; colors: Record<string, string> }[];
      limits: { fileBytes: number; totalBytes: number; files: number };
    };
    expect(Object.keys(body).sort()).toEqual([
      "api_version",
      "capabilities",
      "check_id",
      "contract",
      "engine",
      "guidance_id",
      "limits",
      "palettes",
      "sdk_version",
    ]);
    expect(body.api_version).toBe(1);
    expect(body.guidance_id).toMatch(/^guidance:[0-9a-f]{8}$/);
    expect(body.check_id).toMatch(/^sha256:[0-9a-f]{16}$/);
    // 体积上限与配色建议是 Contract 15 加的：studio 的闸门读同一份
    expect(body.limits).toEqual({ fileBytes: 2 << 20, totalBytes: 32 << 20, files: 200 });
    expect(body.palettes.length).toBeGreaterThan(0);
    expect(body.engine).toMatch(/^sha256:[0-9a-f]{16}$/);
    // 预览与线上对账用：它必须是个真版本号，不是占位
    expect(body.sdk_version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(body.capabilities.length).toBeGreaterThan(0);
    expect(body.capabilities.some((c) => c.path === "site.name")).toBe(true);
  });

  it("只接受 GET", async () => {
    const res = await call("/api/site/meta", { method: "POST" });
    expect(res.status).toBe(405);
  });
});

describe("公开平台资源", () => {
  it("engine.mjs 公开、带 engine id，内容是可执行的 render.mjs", async () => {
    const meta = (await (await call("/api/site/meta")).json()) as { engine: string };
    const res = await call("/api/site/engine.mjs");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-engine-id")).toBe(meta.engine);
    await expect(res.text()).resolves.toContain("export function renderTemplate");
  });

  it("sdk.js 公开、带 SDK", async () => {
    const res = await call("/api/site/sdk.js");
    expect(res.status).toBe(200);
    await expect(res.text()).resolves.toContain("window.SiteCrm = SiteCrm");
  });

  it("check.mjs 公开、带 check id，内容是 runChecks", async () => {
    const meta = (await (await call("/api/site/meta")).json()) as { check_id: string };
    const res = await call("/api/site/check.mjs");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-check-id")).toBe(meta.check_id);
    await expect(res.text()).resolves.toContain("runChecks");
  });

  it("guidance 公开、带 guidance id", async () => {
    const meta = (await (await call("/api/site/meta")).json()) as { guidance_id: string };
    const res = await call("/api/site/guidance");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-guidance-id")).toBe(meta.guidance_id);
    await expect(res.text()).resolves.toContain("渲染");
  });

  it("sample-data 公开、恒为假样本并带 raw", async () => {
    const res = await call("/api/site/sample-data");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      sample?: boolean;
      raw?: { plans?: unknown[]; me?: unknown; subscription?: { code?: string }; orders?: { items?: unknown[] } };
    };
    expect(body.sample).toBe(true);
    expect(Array.isArray(body.raw?.plans)).toBe(true);
    expect(body.raw?.subscription?.code).toBe("SAMPLE-CODE-0000");
    expect(Array.isArray(body.raw?.orders?.items)).toBe(true);
  });
});
