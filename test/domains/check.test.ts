import { describe, expect, it } from "vitest";

import { runDomainCheck } from "../../src/domains/check";

import type { DomainView as RawDomainView } from "../../src/platform/domains";

const DNS_TYPE = { A: 1, NS: 2, CNAME: 5, TXT: 16, AAAA: 28 } as const;

interface Answer {
  name: string;
  type: number;
  data: string;
}

function raw(overrides: Partial<RawDomainView> = {}): RawDomainView {
  return {
    hostname: "www.brand.com",
    kind: "site",
    state: "active",
    enabled: true,
    hostname_status: "active",
    cert_status: "active",
    cert_expires_at: "2027-02-20T00:00:00Z",
    dcv_available: true,
    cf_hostname_id: "cf-1",
    created_at: "2026-11-22T00:00:00Z",
    verified_at: "2026-11-22T00:00:00Z",
    last_checked_at: "2026-11-22T00:00:00Z",
    last_error: null,
    dns: {
      target: "origin-site.clever-vpn.org",
      ownership: null,
      dcv: [
        {
          type: "CNAME",
          name: "_acme-challenge.www.brand.com",
          value: "www.brand.com.abc.dcv.cloudflare.com",
        },
      ],
    },
    ...overrides,
  };
}

function answer(name: string, type: keyof typeof DNS_TYPE, data: string): Answer {
  return { name, type: DNS_TYPE[type], data };
}

function fakeFetch(opts: {
  dns?: Answer[];
  head?: number;
  fail?: boolean;
}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (opts.fail) throw new Error("network down");
    const url = new URL(String(input));
    const host = url.hostname;
    if (host === "cloudflare-dns.com" || host === "dns.google") {
      const name = url.searchParams.get("name") ?? "";
      const typeName = (url.searchParams.get("type") ?? "") as keyof typeof DNS_TYPE;
      const type = DNS_TYPE[typeName];
      const answers = (opts.dns ?? []).filter((a) => a.type === type && a.name === name);
      return new Response(JSON.stringify({ Status: 0, Answer: answers }), {
        status: 200,
        headers: { "content-type": "application/dns-json" },
      });
    }
    if (init?.method === "HEAD") {
      return new Response(null, { status: opts.head ?? 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

describe("runDomainCheck", () => {
  it("NS 在 zone apex 上也能识别（www 本身没有 NS）", async () => {
    const check = await runDomainCheck(
      raw(),
      {
        fetch: fakeFetch({
          head: 200,
          dns: [
            answer("brand.com", "NS", "ada.ns.cloudflare.com"),
            answer("www.brand.com", "CNAME", "origin-site.clever-vpn.org"),
            answer("_acme-challenge.www.brand.com", "CNAME", "www.brand.com.abc.dcv.cloudflare.com"),
          ],
        }),
      },
    );
    expect(check.provider).toBe("cloudflare");
    expect(check.status).toBe("ready");
  });

  it("全部完成 ⇒ ready", async () => {
    const check = await runDomainCheck(
      raw(),
      {
        fetch: fakeFetch({
          head: 200,
          dns: [
            answer("www.brand.com", "NS", "ada.ns.cloudflare.com"),
            answer("www.brand.com", "CNAME", "origin-site.clever-vpn.org"),
            answer("_acme-challenge.www.brand.com", "CNAME", "www.brand.com.abc.dcv.cloudflare.com"),
          ],
        }),
      },
    );
    expect(check.status).toBe("ready");
    expect(check.provider).toBe("cloudflare");
    expect(check.steps.map((s) => s.status)).toEqual(["done", "done"]);
  });

  it("记录都没加 ⇒ needs_action，且不展示归属验证（备用步骤）", async () => {
    const check = await runDomainCheck(
      raw({
        state: "pending",
        hostname_status: "pending",
        cert_status: "pending_validation",
        dns: {
          target: "origin-site.clever-vpn.org",
          ownership: {
            type: "TXT",
            name: "_cf-custom-hostname.www.brand.com",
            value: "token-1",
          },
          dcv: [
            {
              type: "CNAME",
              name: "_acme-challenge.www.brand.com",
              value: "www.brand.com.abc.dcv.cloudflare.com",
            },
          ],
        },
      }),
      {
        fetch: fakeFetch({
          head: 522,
          dns: [answer("www.brand.com", "NS", "ns1.example.net")],
        }),
      },
    );
    expect(check.status).toBe("needs_action");
    expect(check.provider).toBe("other");
    expect(check.steps.map((s) => s.id)).toEqual(["traffic", "dcv"]);
    expect(check.steps.map((s) => s.status)).toEqual(["todo", "todo"]);
    expect(check.steps[0]?.fix).toContain("CNAME");
    expect(check.steps[1]?.fix).toContain("CNAME");
  });

  it("访问已通但 hostname 还没 active ⇒ 才出现归属验证，且不拉成 needs_action", async () => {
    const check = await runDomainCheck(
      raw({
        state: "pending",
        hostname_status: "pending",
        cert_status: "active",
        dns: {
          target: "origin-site.clever-vpn.org",
          ownership: {
            type: "TXT",
            name: "_cf-custom-hostname.www.brand.com",
            value: "token-1",
          },
          dcv: [
            {
              type: "CNAME",
              name: "_acme-challenge.www.brand.com",
              value: "www.brand.com.abc.dcv.cloudflare.com",
            },
          ],
        },
      }),
      {
        fetch: fakeFetch({
          head: 200,
          dns: [
            answer("www.brand.com", "NS", "ada.ns.cloudflare.com"),
            answer("www.brand.com", "CNAME", "origin-site.clever-vpn.org"),
            answer("_acme-challenge.www.brand.com", "CNAME", "www.brand.com.abc.dcv.cloudflare.com"),
          ],
        }),
      },
    );
    const ownership = check.steps.find((s) => s.id === "ownership");
    expect(ownership?.status).toBe("todo");
    expect(check.status).toBe("wait");
  });

  it("流量 CNAME 指向错 ⇒ wrong_target", async () => {
    const check = await runDomainCheck(
      raw({
        state: "pending",
        hostname_status: "pending",
        cert_status: "pending_validation",
      }),
      {
        fetch: fakeFetch({
          head: 522,
          dns: [
            answer("www.brand.com", "NS", "ns1.example.net"),
            answer("www.brand.com", "CNAME", "old.example.com"),
          ],
        }),
      },
    );
    expect(check.steps[0]?.problem).toBe("wrong_target");
    expect(check.steps[0]?.fix).toContain("old.example.com");
    expect(check.steps[0]?.fix).toContain("origin-site.clever-vpn.org");
  });

  it("CNAME 指向错、但网站有响应 ⇒ 仍判 wrong_target", async () => {
    const check = await runDomainCheck(
      raw({ state: "pending", hostname_status: "pending", cert_status: "pending_validation" }),
      {
        fetch: fakeFetch({
          head: 200,
          dns: [
            answer("www.brand.com", "NS", "ns1.example.net"),
            answer("www.brand.com", "CNAME", "old.example.com"),
          ],
        }),
      },
    );
    expect(check.steps[0]?.problem).toBe("wrong_target");
    expect(check.steps[0]?.status).toBe("todo");
  });

  it("CNAME 对但网站 522 ⇒ proxy，提示橙云", async () => {
    const check = await runDomainCheck(
      raw({ state: "pending", hostname_status: "pending", cert_status: "pending_validation" }),
      {
        fetch: fakeFetch({
          head: 522,
          dns: [
            answer("www.brand.com", "NS", "ada.ns.cloudflare.com"),
            answer("www.brand.com", "CNAME", "origin-site.clever-vpn.org"),
          ],
        }),
      },
    );
    expect(check.steps[0]?.problem).toBe("proxy");
    expect(check.steps[0]?.fix).toContain("橙云");
  });

  it("续期记录是 TXT ⇒ wrong_type，提示改成 CNAME", async () => {
    const check = await runDomainCheck(
      raw({ state: "pending", hostname_status: "pending", cert_status: "pending_validation" }),
      {
        fetch: fakeFetch({
          head: 200,
          dns: [
            answer("www.brand.com", "NS", "ns1.example.net"),
            answer("www.brand.com", "CNAME", "origin-site.clever-vpn.org"),
            answer("_acme-challenge.www.brand.com", "TXT", "some-token"),
          ],
        }),
      },
    );
    expect(check.steps[1]?.problem).toBe("wrong_type");
    expect(check.steps[1]?.fix).toContain("删掉 TXT");
  });

  it("续期记录已加但还没生效 ⇒ wait，且不给「怎么改」", async () => {
    const check = await runDomainCheck(
      raw({ state: "pending", hostname_status: "pending", cert_status: "pending_validation" }),
      {
        fetch: fakeFetch({
          head: 200,
          dns: [
            answer("www.brand.com", "NS", "ada.ns.cloudflare.com"),
            answer("www.brand.com", "CNAME", "origin-site.clever-vpn.org"),
            answer("_acme-challenge.www.brand.com", "CNAME", "www.brand.com.abc.dcv.cloudflare.com"),
          ],
        }),
      },
    );
    const dcv = check.steps.find((s) => s.id === "dcv");
    expect(dcv?.status).toBe("wait");
    expect(dcv?.fix).toBeNull();
  });

  it("Cloudflare 里是 A/AAAA ⇒ 明确要求删掉现有记录", async () => {
    const check = await runDomainCheck(
      raw({ state: "pending", hostname_status: "pending", cert_status: "pending_validation" }),
      {
        fetch: fakeFetch({
          head: 522,
          dns: [
            answer("www.brand.com", "NS", "ada.ns.cloudflare.com"),
            answer("www.brand.com", "A", "104.21.31.247"),
            answer("www.brand.com", "AAAA", "2606:4700:3032::6815:1ff7"),
          ],
        }),
      },
    );
    const traffic = check.steps[0];
    expect(traffic?.problem).toBe("proxy");
    expect(traffic?.status).toBe("todo");
    expect(traffic?.fix).toContain("删掉");
    expect(traffic?.fix).toContain("A 记录");
  });

  it("CNAME 后面的 target TXT 不算租户记录", async () => {
    const base = fakeFetch({
      head: 200,
      dns: [
        answer("brand.com", "NS", "ada.ns.cloudflare.com"),
        answer("www.brand.com", "CNAME", "origin-site.clever-vpn.org"),
        answer("_acme-challenge.www.brand.com", "CNAME", "www.brand.com.abc.dcv.cloudflare.com"),
      ],
    });
    const withTargetTxt = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (
        (url.hostname === "cloudflare-dns.com" || url.hostname === "dns.google") &&
        url.searchParams.get("name") === "_acme-challenge.www.brand.com" &&
        url.searchParams.get("type") === "TXT"
      ) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              {
                name: "www.brand.com.abc.dcv.cloudflare.com",
                type: 16,
                data: '"target-token"',
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/dns-json" } },
        );
      }
      return base(input, init);
    }) as typeof fetch;

    const check = await runDomainCheck(raw(), { fetch: withTargetTxt });
    const dcv = check.steps.find((s) => s.id === "dcv");
    expect(dcv?.status).toBe("done");
    expect(dcv?.actual.some((r) => r.type === "TXT")).toBe(false);
  });

  it("DNS/HEAD 全失败 ⇒ unknown，不误报", async () => {
    const check = await runDomainCheck(raw(), { fetch: fakeFetch({ fail: true }) });
    expect(check.status).toBe("unknown");
    expect(check.steps.every((s) => s.status === "unknown")).toBe(true);
  });
});
