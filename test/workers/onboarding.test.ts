/**
 * 开通预置 —— 在 workerd 里跑真 D1。
 *
 * 验的是四条纪律：只写 draft、只跑一次、跑过就不再复活、非全新租户一条都不写。
 */
import { beforeEach, describe, expect, it } from "vitest";

import { env as testEnv } from "./apply-migrations";
import { handleAdminOnboarding, needsOnboarding } from "../../src/admin/onboarding";
import { MIGRATION_BUNDLE } from "../../src/db/migrations.generated";
import { listLiveGateways, visibleMethods } from "../../src/payments/gateways";

const ADMIN = "https://crm.test/api/admin/onboarding/seed";

async function seed(actor = "admin@example.com"): Promise<{ seeded: boolean; reason?: string }> {
  const res = await handleAdminOnboarding(new Request(ADMIN, { method: "POST" }), testEnv, actor);
  expect(res).not.toBeNull();
  return (await res!.json()) as { seeded: boolean; reason?: string };
}

async function addAdmin(email: string): Promise<void> {
  const now = new Date().toISOString();
  await testEnv.DB.prepare(
    "INSERT INTO admin_users (email, password_hash, created_at, updated_at) VALUES (?, 'x', ?, ?)",
  )
    .bind(email, now, now)
    .run();
}

async function addPlan(): Promise<void> {
  const now = new Date().toISOString();
  await testEnv.DB.prepare(
    `INSERT INTO plans (id, name, kind, price_minor, currency, licence_limit, status, visibility, trial, created_at, updated_at)
     VALUES ('existing', '已有套餐', 'period', 1000, 'CNY', 1, 'draft', 'public', 0, ?, ?)`,
  )
    .bind(now, now)
    .run();
}

async function counts(): Promise<{ plans: number; promotions: number; gateways: number }> {
  const one = async (sql: string): Promise<number> => {
    const row = await testEnv.DB.prepare(sql).first<{ n: number }>();
    return Number(row?.n ?? 0);
  };
  return {
    plans: await one("SELECT COUNT(*) AS n FROM plans"),
    promotions: await one("SELECT COUNT(*) AS n FROM promotions"),
    gateways: await one("SELECT COUNT(*) AS n FROM payment_gateways"),
  };
}

beforeEach(async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare("DELETE FROM plans"),
    testEnv.DB.prepare("DELETE FROM promotions"),
    testEnv.DB.prepare("DELETE FROM payment_gateways"),
    testEnv.DB.prepare("DELETE FROM admin_users"),
    testEnv.DB.prepare("DELETE FROM settings"),
  ]);
});

describe("开通预置", () => {
  it("全新租户 ⇒ 铺示例草稿 + 自测网关已启用", async () => {
    await addAdmin("owner@example.com");
    expect(await needsOnboarding(testEnv)).toBe(true);

    const res = await seed();
    expect(res.seeded).toBe(true);

    const rows = await testEnv.DB.prepare(
      "SELECT id, status, price_minor, term_days, monthly_quota_gb, licence_limit FROM plans",
    ).all<{
      id: string;
      status: string;
      price_minor: number;
      term_days: number;
      monthly_quota_gb: number;
      licence_limit: number;
    }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results?.[0]?.status).toBe("draft");
    expect(rows.results?.[0]?.price_minor).toBe(3000);
    expect(rows.results?.[0]?.term_days).toBe(30);
    expect(rows.results?.[0]?.monthly_quota_gb).toBe(100);
    expect(rows.results?.[0]?.licence_limit).toBe(3);

    const promos = await testEnv.DB.prepare(
      "SELECT kind, status, auto_apply, visible, badge_label FROM promotions",
    ).all<{
      kind: string;
      status: string;
      auto_apply: number;
      visible: number;
      badge_label: string | null;
    }>();
    expect(promos.results).toHaveLength(2);
    expect(promos.results?.every((p) => p.status === "draft")).toBe(true);
    expect(new Set(promos.results?.map((p) => p.kind))).toEqual(new Set(["coupon", "referral"]));
    const coupon = promos.results?.find((p) => p.kind === "coupon");
    expect(coupon?.auto_apply).toBe(1);
    expect(coupon?.visible).toBe(1);
    expect(coupon?.badge_label).toBe("新客立减 10%");

    const gw = await testEnv.DB.prepare(
      "SELECT driver, status, methods, allowed_emails FROM payment_gateways",
    ).first<{ driver: string; status: string; methods: string; allowed_emails: string }>();
    expect(gw?.driver).toBe("mock");
    expect(gw?.status).toBe("live");
    // 缺省同时支持支付宝与微信（与网关表单的默认一致）
    expect(JSON.parse(gw?.methods ?? "[]")).toEqual(["alipay", "wechat"]);
    expect(JSON.parse(gw?.allowed_emails ?? "[]")).toEqual(["owner@example.com"]);

    const live = await listLiveGateways(testEnv);
    expect(live).toHaveLength(1);
    expect(visibleMethods(live[0]!, "owner@example.com", testEnv)).toEqual(["alipay", "wechat"]);
    expect(visibleMethods(live[0]!, "other@example.com", testEnv)).toEqual([]);

    expect(await needsOnboarding(testEnv)).toBe(false);
  });

  it("第二次调用不写第二份", async () => {
    await addAdmin("owner@example.com");
    await seed();
    const before = await counts();

    const again = await seed();
    expect(again.seeded).toBe(false);
    expect(await counts()).toEqual(before);
  });

  it("已有套餐 ⇒ 一条都不写", async () => {
    await addAdmin("owner@example.com");
    await addPlan();

    const res = await seed();
    expect(res.seeded).toBe(false);
    expect(await counts()).toEqual({ plans: 1, promotions: 0, gateways: 0 });
  });

  it("已经有两个管理员 ⇒ 一条都不写", async () => {
    await addAdmin("owner@example.com");
    await addAdmin("second@example.com");

    const res = await seed();
    expect(res.seeded).toBe(false);
    expect(await counts()).toEqual({ plans: 0, promotions: 0, gateways: 0 });
  });

  it("删光示例后再进后台不会复活", async () => {
    await addAdmin("owner@example.com");
    await seed();

    await testEnv.DB.batch([
      testEnv.DB.prepare("DELETE FROM plans"),
      testEnv.DB.prepare("DELETE FROM promotions"),
      testEnv.DB.prepare("DELETE FROM payment_gateways"),
    ]);

    const again = await seed();
    expect(again.seeded).toBe(false);
    expect(await counts()).toEqual({ plans: 0, promotions: 0, gateways: 0 });
  });

  it("历史 active 测试网关只在白名单非空时补成 live", async () => {
    await addAdmin("owner@example.com");
    await seed();

    const migration = MIGRATION_BUNDLE.files.find((f) => f.name === "0015_seed_mock_gateway.sql");
    expect(migration).toBeTruthy();

    async function repairWithWhitelist(emails: string | null): Promise<string | undefined> {
      await testEnv.DB.prepare(
        "UPDATE payment_gateways SET status = 'active', allowed_emails = ? WHERE driver = 'mock'",
      )
        .bind(emails)
        .run();
      for (const statement of migration?.statements ?? []) {
        await testEnv.DB.prepare(statement).run();
      }
      const row = await testEnv.DB.prepare(
        "SELECT status FROM payment_gateways WHERE driver = 'mock'",
      ).first<{ status: string }>();
      return row?.status;
    }

    expect(await repairWithWhitelist('["owner@example.com"]')).toBe("live");
    expect(await repairWithWhitelist(null)).toBe("active");
  });
});
