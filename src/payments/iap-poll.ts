/**
 * 商店订单的 cron 查单（与网关的 `queryOnce` 同一个"结论"形状）
 *
 * 为什么必须有：`POST /orders/iap` 落下的 `pending` 单（Google 家长审批、延迟入账、
 * 客户端提交后网络断了）不能只靠客户端重试 —— 商品是**一次性**的，客户端不重试就永远
 * 停在 pending。cron 每轮把到点的 iap 单再问一次商店，查到了就走同一个
 * `settlePaidOrder()`。
 *
 * 原则与网关一致：**通知/凭据只当触发器，真相以回源查询为准**。
 */
import { consumeGooglePurchase, verifyApplePurchase, verifyGooglePurchase } from "./iap";
import { refundIapOrder } from "./refund";
import { decryptSecret } from "./secret";
import { loadStoreChannel } from "./store-channels";
import { PAYABLE_COLUMNS, settlePaidOrder } from "./notify";

import type { Env } from "../env";
import type { StoreChannelConfig, StoreSecret } from "./iap";
import type { PayableOrder } from "./notify";

export type IapVerdict = "paid" | "pending" | "terminal" | "no_query" | "error";

export interface IapOutcome {
  verdict: IapVerdict;
  message?: string;
}

/**
 * "不用再查/不用再 consume"的哨兵值（与 `payments/poll.ts` 同一个值）。
 *
 * 不能拿 NULL 表示"做完了"：对查单来说 NULL 是"还没查过"；对 consume 重试来说
 * NULL 是"还没排过"。用哨兵才能让 cron 的取数条件继续只写一次。
 */
export const POLL_STOPPED = "9999-12-31T23:59:59.000Z";

/** Google 漏 consume 会被自动退款，重试节奏要足够密（30 分钟 × 3 天） */
export const IAP_CONSUME_RETRY_MINUTES = 30;
/** 超过 3 天仍未 consume：商店侧大概率已自动退款，停止无意义的重试 */
export const IAP_CONSUME_MAX_AGE_MS = 3 * 24 * 60 * 60_000;
export const IAP_CONSUME_BATCH = 20;

async function channel(env: Env, platform: string): Promise<StoreChannelConfig | null> {
  if (platform !== "apple" && platform !== "google") return null;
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

/** 商品号从订单快照里取（Google 的 `purchases.products.get` 必须要它） */
function productIdOf(order: PayableOrder, platform: string): string {
  try {
    const plan = JSON.parse(order.plan_snapshot) as {
      store_product_id?: Record<string, string>;
    };
    return plan.store_product_id?.[platform] ?? "";
  } catch {
    return "";
  }
}

/**
 * consume 成功（或商店说"已经 consume 过"）⇒ 不再排 consume 重试。
 *
 * 只动 `next_poll_at`：订单状态、`raw_notify` 都不变，查单/结算的证据链不受影响。
 */
export async function markIapConsumed(env: Env, orderId: number, now: Date): Promise<void> {
  await env.DB.prepare(
    `UPDATE orders SET next_poll_at = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(POLL_STOPPED, now.toISOString(), orderId)
    .run();
}

/**
 * consume 失败 ⇒ 排下一次重试。
 *
 * 用 `next_poll_at` 当"consume 重试时钟"（paid 单不再参与 pending 查单，两者不冲突）；
 * `poll_attempts` 只作运维观测，不参与退避判断。
 */
export async function scheduleIapConsumeRetry(
  env: Env,
  orderId: number,
  now: Date,
): Promise<void> {
  const next = new Date(now.getTime() + IAP_CONSUME_RETRY_MINUTES * 60_000).toISOString();
  await env.DB.prepare(
    `UPDATE orders SET next_poll_at = ?, poll_attempts = poll_attempts + 1, updated_at = ?
      WHERE id = ?`,
  )
    .bind(next, now.toISOString(), orderId)
    .run();
}

/**
 * Google 收尾：已 consume 过就只标记；没 consume 就调商店。
 *
 * 落库之后才允许调用（consume 早了凭据就没了）。失败**不回滚订单**，只排下一轮。
 */
export async function finishGoogleConsume(
  env: Env,
  orderId: number,
  channel: StoreChannelConfig,
  productId: string,
  purchaseToken: string,
  deps: { fetch?: typeof fetch; now?: Date; consumed?: boolean } = {},
): Promise<boolean> {
  const now = deps.now ?? new Date();
  if (deps.consumed) {
    await markIapConsumed(env, orderId, now);
    return true;
  }
  const ok = await consumeGooglePurchase(channel, productId, purchaseToken, {
    fetch: deps.fetch,
    now,
  }).catch(() => false);
  if (ok) {
    await markIapConsumed(env, orderId, now);
    return true;
  }
  await scheduleIapConsumeRetry(env, orderId, now);
  return false;
}

/**
 * 问一次商店。
 *
 * @returns `paid` 已结算 / `pending` 还没确认（排下一轮）/ `terminal` 已退款作废 /
 *          `no_query` 没法查（渠道没启用、缺凭据）/ `error` 这次失败（排下一轮）
 */
export async function queryIapOnce(
  env: Env,
  order: PayableOrder,
  deps: { fetch?: typeof fetch; now?: Date } = {},
): Promise<IapOutcome> {
  const platform = order.payment_method;
  const ch = await channel(env, platform);
  if (!ch) return { verdict: "no_query", message: "store_channel_not_live" };

  const tradeNo = order.provider_trade_no ?? "";
  if (!tradeNo) return { verdict: "no_query", message: "no_transaction" };

  const now = deps.now ?? new Date();
  const verified =
    platform === "apple"
      ? await verifyApplePurchase(ch, `h.${btoa(JSON.stringify({ transactionId: tradeNo }))}.s`, {
          fetch: deps.fetch,
          now,
        })
      : await verifyGooglePurchase(ch, productIdOf(order, platform), tradeNo, {
          fetch: deps.fetch,
          now,
        });

  if (!verified.ok) {
    // 商店查不到（404 / 400）说明这笔凭据根本不存在 ⇒ 别无限重试
    if (verified.code === "invalid_receipt") {
      return { verdict: "no_query", message: verified.message };
    }
    return { verdict: "error", message: verified.message };
  }

  const purchase = verified.purchase;
  // 已退款 / 已撤销：走同一条作废路径，然后不用再查
  if (purchase.revoked) {
    await refundIapOrder(env, {
      iapKey: `${platform}:${tradeNo}`,
      reason: `stores:${platform}:revoked`,
      now,
    });
    return { verdict: "terminal" };
  }

  // Google 的"待处理"（家长审批 / 延迟入账）：还不是钱，排下一轮
  if (purchase.pending) {
    return { verdict: "pending" };
  }

  await settlePaidOrder(env, order, tradeNo, purchase.raw, now);

  // 落库之后才 consume（Google）；失败不回滚订单，下一轮会再试
  if (platform === "google") {
    await finishGoogleConsume(env, order.id, ch, purchase.productId, tradeNo, {
      fetch: deps.fetch,
      now,
      consumed: purchase.consumed,
    });
  }
  return { verdict: "paid" };
}

export interface IapConsumeReport {
  scanned: number;
  consumed: number;
  failed: number;
  /** 已撤销 / 缺商品号或 token / 已超过 3 天：不再重试 */
  skipped: number;
  errors: string[];
}

/**
 * 已 paid 但 consume 失败的 Google 单：cron 重试路径。
 *
 * 为什么不能只靠 `pollPendingOrders`：它只捞 `status='pending'`，而 consume 失败时
 * 订单已经 `paid/provisioning/active`。Google 对未 consume 的一次性商品约 3 天后自动退款，
 * 所以这里用 `orders.next_poll_at` 单独排一条 30 分钟的重试时钟，成功/放弃才写哨兵。
 *
 * 不新增表：`next_poll_at` 记"下一次重试时间"，`poll_attempts` 记尝试次数（仅供观测）。
 */
export async function retryGoogleConsumes(
  env: Env,
  deps: { fetch?: typeof fetch; now?: Date; limit?: number } = {},
): Promise<IapConsumeReport> {
  const now = deps.now ?? new Date();
  const report: IapConsumeReport = { scanned: 0, consumed: 0, failed: 0, skipped: 0, errors: [] };
  const cutoff = new Date(now.getTime() - IAP_CONSUME_MAX_AGE_MS).toISOString();

  const rows = await env.DB.prepare(
    `SELECT ${PAYABLE_COLUMNS}, paid_at FROM orders
      WHERE source = 'iap' AND payment_method = 'google'
        AND status IN ('paid', 'provisioning', 'active')
        AND (next_poll_at IS NULL OR next_poll_at <= ?)
        AND (next_poll_at IS NOT NULL OR COALESCE(paid_at, created_at) >= ?)
      ORDER BY next_poll_at IS NULL DESC, next_poll_at ASC, id ASC
      LIMIT ?`,
  )
    .bind(now.toISOString(), cutoff, deps.limit ?? IAP_CONSUME_BATCH)
    .all<PayableOrder & { paid_at: string | null }>();

  const orders = rows.results ?? [];
  report.scanned = orders.length;

  for (const order of orders) {
    // 付款后超过 3 天：商店侧大概率已自动退款，继续 consume 没有意义。
    // 用 `paid_at` 而不是 `created_at`：Google 待处理单可能先落 pending、几天后才真正付款。
    const paidAt = order.paid_at ?? order.created_at;
    if (paidAt < cutoff) {
      await markIapConsumed(env, order.id, now);
      report.skipped += 1;
      continue;
    }

    const ch = await channel(env, "google");
    if (!ch) {
      await scheduleIapConsumeRetry(env, order.id, now);
      report.failed += 1;
      report.errors.push(`${order.code}: store_channel_not_live`);
      continue;
    }

    const productId = productIdOf(order, "google");
    const token = order.provider_trade_no ?? "";
    if (!productId || !token) {
      await markIapConsumed(env, order.id, now);
      report.skipped += 1;
      continue;
    }

    const verified = await verifyGooglePurchase(ch, productId, token, {
      fetch: deps.fetch,
      now,
    });
    if (!verified.ok) {
      // verify 层会把网络/凭据抖动也收成 `invalid_receipt`；为了不漏掉 3 天窗口，
      // 这里一律排下一轮（由 `IAP_CONSUME_MAX_AGE_MS` 兜底），不把订单当成已处理。
      await scheduleIapConsumeRetry(env, order.id, now);
      report.failed += 1;
      report.errors.push(`${order.code}: ${verified.message}`);
      continue;
    }

    // 回源说已撤销：与 pending 查单同一条作废路径（退款通知丢了也不会一直留着权益）
    if (verified.purchase.revoked) {
      await refundIapOrder(env, {
        iapKey: `google:${token}`,
        reason: "stores:google:revoked",
        now,
      });
      await markIapConsumed(env, order.id, now);
      report.skipped += 1;
      continue;
    }

    const ok = await finishGoogleConsume(env, order.id, ch, productId, token, {
      fetch: deps.fetch,
      now,
      consumed: verified.purchase.consumed,
    });
    if (ok) report.consumed += 1;
    else {
      report.failed += 1;
      report.errors.push(`${order.code}: consume failed`);
    }
  }

  return report;
}
