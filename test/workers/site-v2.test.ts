/**
 * 站点 API v2：studio 交最终 output + 源包归档，CRM 只存/托管。
 */
import { exports as rawExports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

import { env as testEnv } from "./apply-migrations";
import { issueSiteAccess } from "../../src/site/access";
import { outputShaOf, sourceShaOf, rollbackV2, type PackageFileRef, type StarterPackage } from "../../src/site/v2";
import { readPointer } from "../../src/site/publish";
import { SDK_VERSION } from "../../src/site/sdk";

const worker = rawExports as unknown as {
  default: { fetch(request: Request): Promise<Response> };
};
const handle = (request: Request) => worker.default.fetch(request);

const TENANT = "0";
const SITES = (testEnv as unknown as { SITES: R2Bucket }).SITES!;

function envOf(): void {
  (testEnv as unknown as Record<string, unknown>).APP_SECRET = "site-v2-test-key";
}

async function token(): Promise<string> {
  envOf();
  return (await issueSiteAccess(testEnv as never, TENANT))!;
}

async function call(path: string, bearer?: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (bearer) headers.set("authorization", `Bearer ${bearer}`);
  return handle(new Request(`https://crm.test${path}`, { ...init, headers }));
}

function b64(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return btoa(out);
}

async function asset(bearer: string, sha: string): Promise<Uint8Array> {
  const res = await call(`/api/site/v2/package/assets/${sha.replace(/^sha256:/, "")}`, bearer);
  expect(res.status).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
}

beforeEach(async () => {
  await testEnv.DB.prepare("DELETE FROM site_releases").run();
  await testEnv.DB.prepare("DELETE FROM site_pointer_log").run();
  if (testEnv.HOSTS) await testEnv.HOSTS.delete(`site:${TENANT}:active`);
  const listed = await SITES.list({ prefix: "art/" });
  for (const obj of listed.objects) await SITES.delete(obj.key);
});

describe("站点 API v2", () => {
  it("canonical hash 向量与 studio 一致", async () => {
    const files: PackageFileRef[] = [
      {
        path: "index.html",
        sha256: "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
        bytes: 4,
        kind: "content",
      },
    ];
    const settings = { values: { site: { name: "Acme" } }, collections: { downloads: [] } };
    expect(
      await sourceShaOf(files, settings, {
        template_standard: "2.5",
        sdk_version: "2.1.0",
        crm_api_version: 1,
      }),
    ).toBe("sha256:902fd5d4eeb92e6e5755230198a64f5c86d31a1c445cbb08f36f8a51a5d16d44");
    expect(await outputShaOf(files)).toBe(
      "sha256:f59685259fd944be34fcb4ff6484f3cf04acd4d65c64f9dd1865352ba373ec01",
    );
  });

  it("starter → 源包 + 最终 output → 发布 → 读源包/资产", async () => {
    const bearer = await token();
    const starterRes = await call("/api/site/v2/starter", bearer);
    expect(starterRes.status).toBe(200);
    const starter = (await starterRes.json()) as StarterPackage & { sample: unknown };
    expect(starter.manifest.template_standard).toBeTruthy();
    expect(starter.manifest.sdk_version).toBeTruthy();
    expect(starter.manifest.crm_api_version).toBe(1);
    expect(starter.manifest.files.length).toBeGreaterThan(0);
    expect(starter.manifest.sdk_version).toBe(SDK_VERSION);
    expect(starter.manifest.files.some((f) => f.path === "render.mjs" || f.path === "check.mjs")).toBe(false);
    expect(starter.manifest.files.some((f) => f.path === "_crm/sdk.js" && f.kind === "platform")).toBe(true);
    expect(starter.settings.values).toBeTruthy();

    const sourceFiles: Array<{ path: string; content_b64: string }> = [];
    const outputFiles: Array<{ path: string; content_b64: string }> = [];
    const refs: PackageFileRef[] = [];
    for (const file of starter.manifest.files) {
      const bytes = await asset(bearer, file.sha256);
      sourceFiles.push({ path: file.path, content_b64: b64(bytes) });
      outputFiles.push({ path: file.path, content_b64: b64(bytes) });
      refs.push({ path: file.path, sha256: file.sha256, bytes: file.bytes, kind: file.kind });
    }
    const outputSha = await outputShaOf(refs);

    const body = {
      idem_key: starter.manifest.source_sha,
      source: { manifest: starter.manifest, settings: starter.settings },
      sourceFiles,
      files: outputFiles,
      manifest: { output_sha: outputSha },
    };
    const published = await call("/api/site/v2/publish", bearer, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(published.status).toBe(200);
    const result = (await published.json()) as { seq: number; sourceSha: string; outputSha: string };
    expect(result.seq).toBe(1);
    expect(result.sourceSha).toBe(starter.manifest.source_sha);
    expect(result.outputSha).toBe(outputSha);

    const list = (await (await call("/api/site/v2/releases", bearer)).json()) as {
      releases: Array<{ seq: number; source_sha: string; sdk_version: string }>;
    };
    expect(list.releases).toHaveLength(1);
    expect(list.releases[0]).toMatchObject({ seq: 1, source_sha: starter.manifest.source_sha });

    const sourceRes = await call("/api/site/v2/releases/1/source", bearer);
    expect(sourceRes.status).toBe(200);
    const source = (await sourceRes.json()) as { manifest: { source_sha: string }; settings: unknown };
    expect(source.manifest.source_sha).toBe(starter.manifest.source_sha);
    expect(source.settings).toEqual(starter.settings);

    const idem = await call("/api/site/v2/publish", bearer, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(((await idem.json()) as { idempotent: boolean }).idempotent).toBe(true);

    expect((await call("/api/site/meta", bearer)).status).toBe(404);

    await rollbackV2(testEnv as never, TENANT, 1, "test");
    const pointer = await readPointer(testEnv as never, TENANT);
    expect(pointer?.releaseSeq).toBe(1);
  });

  it("没有 sacc_ 不能读 starter / 发布", async () => {
    expect((await call("/api/site/v2/starter")).status).toBe(401);
    expect(
      (
        await call("/api/site/v2/publish", undefined, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(401);
  });
});
