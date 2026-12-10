/**
 * 商店回调（ASSN V2 / RTDN）—— **只当触发器**
 *
 * 与网关回调同一条原则：通知到达后**立刻回源查一次**，查不到钱就什么都不发生。
 * 所以这里不验签：我们只用通知里的"事务号"去定位订单，然后向 Apple / Google
 * 重新查这笔交易的真实状态。伪造一个通知最多让我们白查一次。
 *
 * 购买通知（Apple `ONE_TIME_CHARGE` / Google `ONE_TIME_PRODUCT_PURCHASED`）只是
 * **触发器**：凭据 → 回源 → 用凭据里的 account token 反查 `customers.uuid` →
 * 用商品号反查套餐 → 走与 `POST /orders/iap` **完全相同**的落单/结算函数。
 * 通知本身不认账，客户端仍可补交同一个凭据，`iap_key` 保证只有一单。
 *
 * 两个路径都**永远回 200**（除报文本身无法解析）：非 200 会让商店无限重投。
 */
import { verifyApplePurchase, verifyGooglePurchase } from "../payments/iap";
import { settleVerifiedIapPurchase } from "../payments/iap-order";
import { refundIapOrder } from "../payments/refund";
import { decryptSecret } from "../payments/secret";
import { loadStoreChannel } from "../payments/store-channels";

import type { Env } from "../env";
import type { StoreChannelConfig, StoreSecret } from "../payments/iap";

/** Apple 一次性商品购买通知。`ONE_TIME_CHARGE` 是现行类型，其余为兼容旧/变体报文 */
const APPLE_PURCHASE_TYPES = new Set([
  "ONE_TIME_CHARGE",
  "ONE_TIME_PRODUCT_PURCHASED",
  "ONE_TIME_PURCHASED",
  "ONE_TIME_PURCHASE",
]);

/** Google RTDN oneTimeProductNotification.notificationType */
const GOOGLE_PURCHASED = 1;
const GOOGLE_CANCELED = 2;

const b64url = (text: string): string =>
  btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function decodeJwsPayload(jws: string): Record<string, unknown> | null {
  const parts = jws.split(".");
  if (parts.length < 2) return null;
  try {
    const pad = (parts[1] ?? "").length % 4 === 0 ? "" : "=".repeat(4 - ((parts[1] ?? "").length % 4));
    const raw = atob((parts[1] ?? "").replace(/-/g, "+").replace(/_/g, "/") + pad);
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function channel(env: Env, platform: "apple" | "google"): Promise<StoreChannelConfig | null> {
  const row = await loadStoreChannel(env, platform);
  if (!row || row.status !== "live") return null;
  const plain = await decryptSecret(env, row.secret_enc);
  if (!plain) return null;
  try {
    return {
      platform,
      endpoint: (row.endpoint || "").replace(/\/+$/, ""),
      identifier: row.identifier,
      environment: row.environment,
      secret: JSON.parse(plain) as StoreSecret,
    };
  } catch {
    return null;
  }
}

function ok(body: unknown = { ok: true }): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/**
 * account token 是**唯一的账号绑定证据**：通知里没有任何登录态，只能靠它反查客户。
 * 大小写不敏感是安全的（uuid 本来就不区分大小写，且 token 由我们下发）。
 */
async function customerByAccountToken(
  env: Env,
  token: string | null,
): Promise<{ id: number; uuid: string } | null> {
  const account = String(token ?? "").trim().toLowerCase();
  if (!account) return null;
  return env.DB.prepare(`SELECT id, uuid FROM customers WHERE uuid = ?`)
    .bind(account)
    .first<{ id: number; uuid: string }>();
}

/** Apple 购买通知：回源 → 找客户 → 落单/结算（与客户端补交同一条路径） */
async function handleApplePurchase(env: Env, data: { signedTransactionInfo?: string }): Promise<Response> {
  const info = data.signedTransactionInfo ? decodeJwsPayload(data.signedTransactionInfo) : null;
  const transactionId = String(info?.transactionId ?? "").trim();
  if (!transactionId) return ok({ ignored: "no_transaction" });

  const ch = await channel(env, "apple");
  if (!ch) return ok({ ignored: "channel_not_live" });

  // 回源：通知里的 transactionId 只是查单键，真伪由 Apple 说了算
  const fakeReceipt = `h.${b64url(JSON.stringify({ transactionId }))}.s`;
  const verified = await verifyApplePurchase(ch, fakeReceipt);
  if (!verified.ok) return ok({ ignored: verified.code });

  const customer = await customerByAccountToken(env, verified.purchase.accountToken);
  if (!customer) return ok({ ignored: "unknown_account" });

  const result = await settleVerifiedIapPurchase(env, {
    platform: "apple",
    channel: ch,
    purchase: verified.purchase,
    customerId: customer.id,
    customerUuid: customer.uuid,
  });
  if (!result.ok) return ok({ ignored: result.code });
  return ok({ result });
}

/** Google 购买通知：sku 只用来发起回源，真相仍以 store 响应为准 */
async function handleGooglePurchase(
  env: Env,
  oneTime: { sku?: string },
  token: string,
): Promise<Response> {
  const productId = String(oneTime.sku ?? "").trim();
  if (!productId) return ok({ ignored: "no_sku" });

  const ch = await channel(env, "google");
  if (!ch) return ok({ ignored: "channel_not_live" });

  const verified = await verifyGooglePurchase(ch, productId, token);
  if (!verified.ok) return ok({ ignored: verified.code });

  const customer = await customerByAccountToken(env, verified.purchase.accountToken);
  if (!customer) return ok({ ignored: "unknown_account" });

  const result = await settleVerifiedIapPurchase(env, {
    platform: "google",
    channel: ch,
    purchase: verified.purchase,
    customerId: customer.id,
    customerUuid: customer.uuid,
  });
  if (!result.ok) return ok({ ignored: result.code });
  return ok({ result });
}

/** Apple ASSN V2：`{ signedPayload }` */
async function handleAppleAssn(env: Env, request: Request): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { signedPayload?: string } | null;
  if (!body?.signedPayload) return new Response("bad payload", { status: 400 });

  const outer = decodeJwsPayload(body.signedPayload);
  const type = String(outer?.notificationType ?? "");
  const data = (outer?.data ?? {}) as { signedTransactionInfo?: string };

  if (APPLE_PURCHASE_TYPES.has(type)) return handleApplePurchase(env, data);

  // 退款/撤销：钱退回去了才作废订单与权益
  if (type !== "REFUND" && type !== "REVOKE") return ok({ ignored: type || "unknown" });

  const info = data.signedTransactionInfo ? decodeJwsPayload(data.signedTransactionInfo) : null;
  const transactionId = String(info?.transactionId ?? "").trim();
  if (!transactionId) return ok({ ignored: "no_transaction" });

  const ch = await channel(env, "apple");
  if (!ch) return ok({ ignored: "channel_not_live" });

  // 回源：把通知里的 transactionId 当成"查单键"，真伪由 Apple 说了算
  const fakeReceipt = `h.${b64url(JSON.stringify({ transactionId }))}.s`;
  const verified = await verifyApplePurchase(ch, fakeReceipt);
  if (!verified.ok) return ok({ ignored: verified.code });
  if (!verified.purchase.revoked) return ok({ ignored: "not_revoked" });

  const result = await refundIapOrder(env, {
    iapKey: `apple:${verified.purchase.transactionId}`,
    reason: `stores:apple:${type}`,
  });
  return ok({ result });
}

/** Google RTDN：Pub/Sub push，`message.data` 是 base64 的 JSON */
async function handleGoogleRtdn(env: Env, request: Request): Promise<Response> {
  const body = (await request.json().catch(() => null)) as
    | { message?: { data?: string } }
    | null;
  const encoded = body?.message?.data;
  if (!encoded) return new Response("bad payload", { status: 400 });

  let inner: Record<string, unknown>;
  try {
    inner = JSON.parse(atob(encoded)) as Record<string, unknown>;
  } catch {
    return new Response("bad payload", { status: 400 });
  }

  const oneTime = (inner.oneTimeProductNotification ?? {}) as {
    purchaseToken?: string;
    notificationType?: number;
    sku?: string;
  };
  const token = String(oneTime.purchaseToken ?? "").trim();
  if (!token) return ok({ ignored: "no_token" });

  const notificationType = Number(oneTime.notificationType ?? 0);
  if (notificationType === GOOGLE_PURCHASED) {
    return handleGooglePurchase(env, oneTime, token);
  }
  if (notificationType !== GOOGLE_CANCELED) {
    return ok({ ignored: `type_${String(oneTime.notificationType ?? "")}` });
  }

  // 取消/撤销：先找订单（商品号在快照里），再回源确认真的 revoked 才退款
  const order = await env.DB.prepare(
    `SELECT plan_snapshot FROM orders WHERE iap_key = ?`,
  )
    .bind(`google:${token}`)
    .first<{ plan_snapshot: string | null }>();
  if (!order?.plan_snapshot) return ok({ ignored: "no_order" });

  const ch = await channel(env, "google");
  if (!ch) return ok({ ignored: "channel_not_live" });

  let productId = "";
  try {
    const plan = JSON.parse(order.plan_snapshot) as { store_product_id?: Record<string, string> };
    productId = plan.store_product_id?.google ?? "";
  } catch {
    return ok({ ignored: "bad_snapshot" });
  }
  if (!productId) return ok({ ignored: "no_product" });

  const verified = await verifyGooglePurchase(ch, productId, token);
  if (!verified.ok) return ok({ ignored: verified.code });
  if (!verified.purchase.revoked) return ok({ ignored: "not_revoked" });

  // 回源确认 revoked 之后才退款；通知里的类型不直接触发
  const cancelResult = await refundIapOrder(env, {
    iapKey: `google:${token}`,
    reason: "stores:google:CANCELED",
  });
  return ok({ result: cancelResult });
}

export async function handleWebhooks(env: Env, request: Request): Promise<Response | null> {
  if (request.method !== "POST") return null;
  const path = new URL(request.url).pathname;
  if (path === "/api/app/v1/webhooks/apple/assn") {
    // 处理失败也回 200：非 200 会让商店无限重投；只有报文无法解析才 400
    return handleAppleAssn(env, request).catch((e: unknown) => {
      console.error(`[store] Apple 通知处理失败: ${e instanceof Error ? e.message : e}`);
      return ok({ ignored: "error" });
    });
  }
  if (path === "/api/app/v1/webhooks/google/rtdn") {
    return handleGoogleRtdn(env, request).catch((e: unknown) => {
      console.error(`[store] Google 通知处理失败: ${e instanceof Error ? e.message : e}`);
      return ok({ ignored: "error" });
    });
  }
  return null;
}
