/**
 * CRM 数据库 schema（Cloudflare D1 / SQLite）
 *
 * 约定（与 cf-api `packages/platform` 一致）：
 *   - 列名 snake_case；金额一律 **INTEGER 最小货币单位**（分），不要 REAL；
 *   - 布尔用 INTEGER 0/1；时间用 TEXT（ISO-8601 UTC 字符串，可直接字典序比较）；
 *   - 结构化数据（快照 / 配置）用 TEXT 存 JSON，不建子表；
 *   - 内部/系统列以 `_` 开头（沿用 cf-api 习惯）。
 *
 * 设计依据：`docs/domain.md`（六条不变量）。改表先改那边。
 *
 * 生成迁移：`npm run db:generate` → `migrations/*.sql`（开发库走 `migrations-dev/`，见 `docs/schema.md`）
 * 应用迁移：本地 `npm run db:migrate:local`；自部署（single）由 `deploy.yml` 在部署前
 * 执行 `wrangler d1 migrations apply --remote`；托管分片（multi）由 CRM 自己在租户
 * 第一次请求时按需执行（`src/db/schema-guard.ts`）。这段注释只讲表怎么来的，不讲
 * 迁移怎么跑 —— 见 `docs/schema.md` §1「应用方式」。
 */
import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// ─────────────────────────────────────────────────────────────
// 身份
// ─────────────────────────────────────────────────────────────

/** 管理员（单账号；需要多人时加 role 列即可） */
export const adminUsers = sqliteTable("admin_users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().unique(),
  password_hash: text("password_hash").notNull(),
  totp_secret: text("totp_secret"),
  totp_enabled: integer("totp_enabled").notNull().default(0),
  failed_attempts: integer("failed_attempts").notNull().default(0),
  locked_until: text("locked_until"),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

/** 后台会话：`id` = sha256(token)；pending=1 表示"密码已过、还差 2FA"的挑战票 */
export const adminSessions = sqliteTable(
  "admin_sessions",
  {
    id: text("id").primaryKey(),
    user_id: integer("user_id").notNull(),
    pending: integer("pending").notNull().default(0),
    created_at: text("created_at").notNull(),
    last_used_at: text("last_used_at").notNull(),
    ip: text("ip"),
    user_agent: text("user_agent"),
  },
  (t) => [index("idx_admin_sessions_user").on(t.user_id)],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    target: text("target"),
    detail: text("detail"),
  },
  (t) => [index("idx_audit_log_at").on(t.at)],
);

/**
 * 客户：**身份**，不含任何权益（见 domain.md §1）。
 *
 * 与 cf-api 的关联挂在 `platform_subscriptions.platform_customer_id` 上（那里才是
 * "这份权益对应谁"），这里不重复存。
 */
export const customers = sqliteTable(
  "customers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /**
     * **不可枚举的稳定标识**：商店账号绑定（Apple `appAccountToken` /
     * Google `obfuscatedAccountId`）的唯一合法来源（契约 §2.3 ①）。
     *
     * 为什么不用 `id`：整数可枚举，且换实例（迁移 / 重建）会变 —— 用它等于让两个人可能
     * 绑到同一个商店账号上。`uuid` 一经发放**永不改变**，注销后也不复用。
     */
    uuid: text("uuid").notNull(),
    email: text("email").notNull().unique(),
    password_hash: text("password_hash"),
    display_name: text("display_name"),
    status: text("status").notNull().default("active"),
    /**
     * 这个用户自己的邀请码（**懒生成**：第一次被要就发一张，之后不变）。
     * NULL = 还没生成过。它是"关系层"的唯一入口，与促销折扣无关。
     */
    referral_code: text("referral_code"),
    /**
     * 退订营销类通知（礼包 / 活动）。**验证码与订单结果不受影响** ——
     * 那是交易必需的信，退订等于关掉账号。见 `notices/store.ts`。
     */
    marketing_opt_out: integer("marketing_opt_out").notNull().default(0),
    created_at: text("created_at").notNull(),
  },
  (t) => [
    // 允许 NULL（未生成），但一旦生成必须全局唯一：撞码 = 归因到错的人
    uniqueIndex("uq_customers_referral_code").on(t.referral_code),
    // 商店绑定靠它，重复 = 两个人共用一个商店账号
    uniqueIndex("uq_customers_uuid").on(t.uuid),
  ],
);

/**
 * 商店渠道（**不是支付网关**，见 `docs/payment.md` §2.4.3.1）
 *
 * 与 `payment_gateways` 的区别：钱不进租户商户号、CRM 不能 `createOrder`（购买在客户端完成）、
 * 到账通知是 ASSN/RTDN 而不是签名回调、退款只能由用户在商店发起。
 * 所以单独一张表，每平台最多一行（同一个开发者账号）。
 *
 * 共享的只有"查单 → `settlePaidOrder()`"这段代码，以及同一套密钥加密
 * （`secret_enc` + 主密钥 `APP_SECRET`）。
 */
export const storeChannels = sqliteTable(
  "store_channels",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** apple | google（唯一） */
    platform: text("platform").notNull(),
    /** API 根地址；有默认值，只有沙盒域名/自建代理才需要改 */
    endpoint: text("endpoint"),
    /** bundle_id（Apple） / package_name（Google）：查单时校验凭据归属 */
    identifier: text("identifier").notNull(),
    /** production | sandbox。**sandbox 只在非生产实例接受** */
    environment: text("environment").notNull().default("production"),
    /** Apple：.p8 + issuer_id + key_id；Google：服务账号 JSON。AES-GCM，主密钥同上 */
    secret_enc: text("secret_enc"),
    /** draft | live | disabled；只有 live 会被查单调用 */
    status: text("status").notNull().default("draft"),
    /** 最近一次查单成功 / 失败，后台"渠道"页直接显示（验收用） */
    last_ok_at: text("last_ok_at"),
    last_error: text("last_error"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("uq_store_channels_platform").on(t.platform)],
);

/** 邮箱验证码：只存哈希，一次一用（按 email 做冷却/次数校验） */
export const emailCodes = sqliteTable("email_codes", {
  email: text("email").primaryKey(),
  code_hash: text("code_hash").notNull(),
  purpose: text("purpose").notNull().default("login"),
  sent_at: text("sent_at").notNull(),
  expires_at: text("expires_at").notNull(),
  attempts: integer("attempts").notNull().default(0),
});

/** App 会话：`id` = sha256(token)，明文只存在客户端安全存储 */
export const appSessions = sqliteTable(
  "app_sessions",
  {
    id: text("id").primaryKey(),
    customer_id: integer("customer_id").notNull(),
    created_at: text("created_at").notNull(),
    last_used_at: text("last_used_at").notNull(),
    revoked_at: text("revoked_at"),
    app_id: text("app_id"),
    ip: text("ip"),
    user_agent: text("user_agent"),
  },
  (t) => [index("idx_app_sessions_customer").on(t.customer_id)],
);

// ─────────────────────────────────────────────────────────────
// 商品与权益
// ─────────────────────────────────────────────────────────────

/**
 * 套餐 = 可售商品定义 —— **可变目录**（目录可以改，成交事实不能改）。
 *
 * 改价 / 改权益直接改这一行即可，**历史不会受污染**，因为事实已经各自冻结：
 *   - `orders.plan_snapshot`：下单瞬间的完整套餐定义；
 *   - `platform_subscriptions.*`：订阅的权益参数与实付价。
 * 所以这里**不需要版本链 / 克隆**：`plan_id` 长期稳定，收入统计可直接 `GROUP BY plan_id`。
 *
 * `status`：`draft` 未上架 / `active` 在售 / `retired` 已下架。
 * retirement **只影响能否再卖**，不影响已售（订阅用自己的快照）。
 *
 * `visibility`：`public` 上架可见；`hidden` 仅系统可用 —— **免费试用套餐**（见
 * domain.md §5）是唯一用途。赠送**不是**套餐：它走礼包核销或调整权益，别再为"赠送"
 * 造一个 0 元套餐。
 */
export const plans = sqliteTable(
  "plans",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** period | traffic | addon */
    kind: text("kind").notNull(),
    price_minor: integer("price_minor").notNull(),
    currency: text("currency").notNull(),
    licence_limit: integer("licence_limit").notNull(),
    term_days: integer("term_days"),
    monthly_quota_gb: real("monthly_quota_gb"),
    traffic_gb: real("traffic_gb"),
    validity_days: integer("validity_days"),
    line_ids: text("line_ids").notNull().default("[]"),
    up_mbps: integer("up_mbps"),
    down_mbps: integer("down_mbps"),
    /**
     * **售卖渠道** JSON：`[{channel:"web_checkout",methods:["alipay"]}]`。
     *
     * 回答的是"在哪儿卖"（自有收银台 / App Store / Google Play），
     * 与"用什么付钱"（`orders.payment_method`）是两个问题 —— 所以不要叫 `channels`。
     */
    sales_channels: text("sales_channels").notNull().default("[]"),
    /**
     * 商店商品 ID：`{"apple"?: string, "google"?: string}`。
     *
     * **由管理员手工定义**，平台不会自动生成 —— 先到 App Store Connect /
     * Play Console 各建一次商品，再把 ID 抄进来（见 `docs/plans.md` §4.1）。
     *   - 两端**不可互换**：是不同的商品注册表，需要各自创建、各自激活；
     *   - 创建后**不可改名**（改 = 新建商品），所以第一次就要起对；
     *   - Apple 区分大小写；Google 只允许小写字母/数字/`.`/`_`。
     *
     * 平台在付款时生成的交易标识（Apple `transactionId` / Google `purchaseToken`）
     * **不放这里**，那是交易事实，落 `orders.provider_trade_no`。
     */
    store_product_id: text("store_product_id").notNull().default("{}"),
    sort_order: integer("sort_order").notNull().default(0),
    /** draft | active | retired */
    status: text("status").notNull().default("draft"),
    /** public | hidden */
    visibility: text("visibility").notNull().default("public"),
    /**
     * **免费试用套餐**（`1` / `0`）。
     *
     * 全库**最多一个**（`uq_plans_trial` 部分唯一索引）—— 它就是"注册后自动开通"的那份权益。
     * 既然是赠送而不是商品，它必须 `price_minor = 0` 且 `visibility = 'hidden'`：
     * 不会出现在 `/plans`，也不能被 `POST /orders` 直接买（那是白嫆入口）。
     * App 需要知道"能不能免费试用"就问 `GET /trial`，不要从价格里猜。
     */
    trial: integer("trial").notNull().default(0),
    retired_at: text("retired_at"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_plans_status").on(t.status, t.sort_order),
    // 只允许一个试用套餐（SQLite 部分唯一索引）
    uniqueIndex("uq_plans_trial").on(t.trial).where(sql`${t.trial} = 1`),
  ],
);

/**
 * 订阅 = **这一份权益现在的完整快照**（域模型见 domain.md §1）。
 *
 * 定位三句话：
 *   - 存"这份权益是什么规则 + 还剩多少 + 在平台上对应谁"；
 *   - **不存**钱（`orders`）、历史（`subscription_changes`）、身份（`customers`）、
 *     商品定义（`plans`）；
 *   - **一个客户最多一行**（`uq_subs_customer`），新购/续费/升级都是"算出新快照
 *     → 覆盖这一行"，所以 `kind` 只可能是 `period` / `traffic`
 *     （加量包不产生订阅行，它只往 `period_extra_gb` 里加数）。
 *
 * 状态不落库：到期看 `expires_at`、用完看额度；`hold*` 只表达"人的意图"。
 *
 * **列名带类型前缀**（`period_*` / `traffic_*`）：只给"单一 kind 专有"的列加，
 * 两种都用的（`expires_at` / `licence_limit` / `line_ids`）不加。
 */
export const platformSubscriptions = sqliteTable(
  "platform_subscriptions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customer_id: integer("customer_id").notNull(),
    /**
     * **最初**让这份权益生效的订单（domain.md I1「权益必须有来源」）。
     *
     * 只在 `action = 'new'` 时写入；续费/加量/升级**不覆盖**它 ——
     * 那些订单的归属看 `subscription_changes.detail.order_id`。
     */
    order_id: integer("order_id"),
    plan_id: text("plan_id").notNull(),
    kind: text("kind").notNull(),
    /**
     * 手工控制位：`none` / `frozen` / `revoked`。
     * **状态是算出来的**（domain.md §1.3）：到期看 `expires_at`，用完看额度；
     * 这一列只表达“人的意图”（管理员冻结 / 退款作废）。
     */
    hold: text("hold").notNull().default("none"),
    hold_reason: text("hold_reason"),
    hold_at: text("hold_at"),
    /**
     * 这份权益的**成交价**（不是账户余额、不是累计付款）。唯一用途是算残值：
     * `residual = paid_minor × 剩余比例`。
     *
     * ⚠️ 加量包/赠送**不得覆盖它** —— 否则残值基准被拉低（那笔钱记在
     * `orders` 与 `subscription_changes` 里）。
     */
    paid_minor: integer("paid_minor").notNull(),
    /** 成交币种。**仅快照**，不参与任何计算（我们单币种） */
    currency: text("currency").notNull(),
    licence_limit: integer("licence_limit").notNull(),

    // ── period 专有 ──
    /** period：计费天数（残值按小时比例折算的依据） */
    period_term_days: integer("period_term_days"),
    /** period：每月额度（来自 `plans.monthly_quota_gb`），按 `period_anchor_day` 重置 */
    period_quota_gb: real("period_quota_gb"),
    /** period：月度重置锚点（1–28，按购买日封顶），cron 据此重置额度 */
    period_anchor_day: integer("period_anchor_day"),
    /**
     * period：**额外流量池**（GB）。三个来源：加量包、礼包赠送、邀请奖励。
     *
     * - 不随月度重置清零；与 `period_quota_gb` 一起被消耗；
     * - 月底用 `min(池子, 平台剩余)` 反推还剩多少 —— **本月没用完的额度不结转**；
     * - 它是 GB 数量，升级时原样搬到新订阅，**不折钱**。
     */
    period_extra_gb: real("period_extra_gb"),
    /** period：上次月结时间（结算 cron 的幂等依据，也用于跳过漏跑的周期） */
    period_settled_at: text("period_settled_at"),

    // ── traffic 专有 ──    /** traffic：流量套餐总量（残值按"剩余/总量"算比例） */
    traffic_total_gb: real("traffic_total_gb"),
    /**
     * traffic：剩余量 —— **缓存**，不是权威值。真实剩余在 cf-api，它随用户使用减少。
     *
     * - 比 `traffic_synced_at` 新过 TTL（15 分钟）后视为过期，需要重新同步；
     * - **任何写平台的操作（如加量包）必须先强制同步**，否则会把用户已用掉的流量还回去；
     * - `null` = 从未同步（≠ 0，不能当"用完"）。
     */
    traffic_remaining_gb: real("traffic_remaining_gb"),
    /** traffic：上面那个缓存最后一次与 cf-api 同步的时间（TTL 判据） */
    traffic_synced_at: text("traffic_synced_at"),
    /** traffic：流量包有效期（天）。仅快照，续费时以套餐当时的值为准 */
    traffic_validity_days: integer("traffic_validity_days"),

    // ── 两种 kind 共用 ──
    line_ids: text("line_ids").notNull().default("[]"),
    /** 这份权益的开始时间；`new` / `upgrade` 时重置，`renewal` / `addon` 不变 */
    started_at: text("started_at").notNull(),
    /** 到期时间；`null` = 永久 / 不限期 */
    expires_at: text("expires_at"),
    /** cf-api 侧的客户 id（落账后回填；未落账 = null，订单会停在 provisioning） */
    platform_customer_id: integer("platform_customer_id"),
    /** cf-api 侧的激活码；`licence_limit` 变化时置 null 等重新落账（旧码立即失效） */
    activation_code: text("activation_code"),
    /**
     * 快照：这份权益是不是**试用**（来自 `plans.trial`）。
     * 不靠"去查套餐"判断 —— 套餐以后被改/被删都不该让历史变准。
     * 它只影响给用户看的文案（`statusOf`），不影响能不能连（那是 cf-api 的事）。
     */
    trial: integer("trial").notNull().default(0),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (t) => [
    // I7：一个客户最多一行（历史留在 orders / subscription_changes）
    uniqueIndex("uq_subs_customer").on(t.customer_id),
    index("idx_subs_due").on(t.kind, t.period_settled_at),
    index("idx_subs_order").on(t.order_id),
  ],
);

/**
 * 通知 = **需要用户注意或行动的事**（不是"事实账"）
 *
 * 与 `subscription_changes` 分工：那张表记"已经发生了什么"（用户主动去看）；
 * 这张表记"要告诉他 / 要他做点什么"（我们要推出去）。
 *
 * 为什么落表而不是当场发信：
 *   1. **解耦** —— 信发不出去不能让券/权益失败；
 *   2. **可控节奏** —— 账号有每日发信配额（默认 5000），发不完就顺延到明天；
 *   3. **幂等** —— `(kind, customer_id, ref_id)` 唯一，重跑 cron 不会发第二封。
 *
 * 同一行也供 App 的「消息」tab 读（`channel` 不落库：一行 = 一件事，
 * 邮件与站内是两种呈现）。
 */
export const notices = sqliteTable(
  "notices",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customer_id: integer("customer_id").notNull(),
    /** gift_claim（有券待领）| gift_auto（权益已到账） */
    kind: text("kind").notNull(),
    /**
     * 幂等锚点：同一次发放只通知一次。
     * `gift_claim` → `promotion_claims.id`；`gift_auto` → 0 元订单 id。
     */
    ref_id: text("ref_id").notNull(),
    /** 文案在**创建时**定稿（邮件与站内同一份，不依赖后来的模板改动） */
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** 绝对链接；没配 `SITE_URL` 时为 NULL（邮件里就只写"打开 App / 官网"） */
    action_url: text("action_url"),
    action_text: text("action_text"),
    /** pending | sent | failed | suppressed | skipped（用户退订 / 无需通知） */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    /** 下次尝试时间（退避）；pending 的才能被泵取走 */
    next_attempt_at: text("next_attempt_at").notNull(),
    sent_at: text("sent_at"),
    created_at: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_notices").on(t.kind, t.customer_id, t.ref_id),
    // 泵的取数索引：`status='pending' AND next_attempt_at <= now`
    index("idx_notices_pending").on(t.status, t.next_attempt_at),
    index("idx_notices_customer").on(t.customer_id, t.id),
  ],
);

/**
 * 运行期配置（键值对）。
 *
 * 只放**运营参数**，不放代码里的常量（阈值/批次这类属于实现，改了要发版）。
 * 目前只有发信配额：`mail_daily_quota` / `mail_soft_ratio`。
 *
 * 为什么配额不写死：Cloudflare Email Service 的日配额按账号不同（示例 5000/天），
 * 租户换账号后不该重新发版。
 */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updated_at: text("updated_at").notNull(),
});

/** 自定义域名的最近一次「状态检查」结果；域名/CF 状态仍在 cf-api，这里只缓存检查结论 */
export const domainChecks = sqliteTable("domain_checks", {
  hostname: text("hostname").primaryKey(),
  status: text("status").notNull(),
  checked_at: text("checked_at").notNull(),
});

/** 权益变更台账：每一笔变化都留痕，客服对账与退款回滚只查这张表 */
export const subscriptionChanges = sqliteTable(
  "subscription_changes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    customer_id: integer("customer_id").notNull(),
    /** 被改的那一行订阅（单行模型下，一个客户就一个 id） */
    subscription_id: integer("subscription_id").notNull(),
    /** new | renewal | upgrade | addon | settle | hold */
    action: text("action").notNull(),
    paid_minor: integer("paid_minor"),
    residual_minor: integer("residual_minor"),
    payable_minor: integer("payable_minor"),
    // 单行模型下“改之前”会被覆盖掉，所以 before / after 必须落在这里：
    // 退款模式 A 回滚到购买前状态的唯一依据（domain.md §1.2）。
    kind_before: text("kind_before"),
    kind_after: text("kind_after"),
    plan_before: text("plan_before"),
    plan_after: text("plan_after"),
    expires_before: text("expires_before"),
    expires_after: text("expires_after"),
    /** `period_extra_gb` 的前后值（只有 period 有） */
    period_extra_before: real("period_extra_before"),
    period_extra_after: real("period_extra_after"),
    detail: text("detail"),
  },
  (t) => [index("idx_changes_customer").on(t.customer_id, t.id)],
);

// ─────────────────────────────────────────────────────────────
// 钱
// ─────────────────────────────────────────────────────────────

/**
 * 订单 = 一次**收款**的商业事实（domain.md §1，细则见 `docs/payments.md`）。
 *
 * ⚠️ 粒度是"**一次支付尝试**"，不是"一次购买意图"：用户点一次「支付」就落一行。
 * 原因是第三方收银台的回调**只带我们下发的那个单号** —— 单号必须永远唯一对应一行，
 * 所以"换一个单号"就必然"换一行"。旧的未付款订单转 `expired`；它的钱晚到了，
 * 照样能凭单号找回并转 `paid`（钱到了必须记账，发不发货另算）。
 *
 * 因此**没有** `payment_attempts` 表：这一行就是那次尝试的全部证据。
 *
 * 关键字段：
 *   - `plan_snapshot`：下单瞬间的套餐快照（改价不影响历史，I2）
 *   - `source`：purchase（自助）/ gift（赠送）/ manual（后台补单）
 *   - `payment_method`：用户看到并选择的方式（`alipay` / `wechat` / …）
 *   - `provider_order_no`：发给服务商的单号，**创建后不可改**（回调靠它定位）
 *   - `refunded_minor`：已退金额缓存（明细在 `refunds`）
 *   - `voided_at`：作废时间（退款模式 A）
 */
export const orders = sqliteTable(
  "orders",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** 人类可读单号，如 ORD-20261023-0001 */
    code: text("code").notNull().unique(),
    customer_id: integer("customer_id").notNull(),
    plan_id: text("plan_id").notNull(),
    /** period | traffic | addon（冗余，便于报表不分表） */
    kind: text("kind").notNull(),
    /** 套餐快照 JSON（价格/额度/有效期/线路，全部冻结） */
    plan_snapshot: text("plan_snapshot").notNull(),
    amount_minor: integer("amount_minor").notNull(),
    /**
     * 促销减免（分）。`amount_minor` 已经是**减免后**的实收，两者不是兄弟关系：
     * `amount_minor = 标价 − discount_minor − 换购残值`。
     * 折扣与赠送分开记账（promotion.md §4）：这里只记“少收的钱”，不记“送的天数”。
     */
    discount_minor: integer("discount_minor").notNull().default(0),
    /** 命中的促销活动；NULL = 没用到任何促销 */
    promotion_id: integer("promotion_id"),
    /** 命中的批次码（`promotion_codes.id`）；主码 / 无码时为 NULL */
    code_id: integer("code_id"),
    currency: text("currency").notNull().default("CNY"),
    /** 实际发给网关的金额/币种；CRM 账本仍是 amount_minor/currency */
    provider_amount_minor: integer("provider_amount_minor"),
    provider_currency: text("provider_currency"),
    /** 下单时冻结的 1 网关币种 = X CNY */
    fx_rate: real("fx_rate"),
    /** purchase | gift | manual */
    source: text("source").notNull().default("purchase"),
    /**
     * 支付方式 —— **用户可见的唯一支付概念**：`alipay` | `wechat` | `paypal` |
     * `stripe` | `transfer` | `manual` | `gift`。
     * 具体走哪家服务商/哪条网关（`gateway_id`）对用户不可见。
     */
    payment_method: text("payment_method").notNull(),
    /**
     * 从哪个壳进来的：`web`（品牌官网）/ `app`（原生客户端）。
     * **只做入口统计** —— 与 `payment_method`（钱在哪里付）正交，别混用。
     */
    entry: text("entry"),
    /** 实际使用的网关（`payment_gateways.id`）；手工补单/赠送/内购为空 */
    gateway_id: integer("gateway_id"),
    /**
     * 我方下发给服务商的单号（回调里带回来的就是它）。
     * **创建后永不修改** —— 改了旧单号的回调就找不到家。
     */
    provider_order_no: text("provider_order_no").unique(),
    /** 服务商侧流水号（退款、对账用） */
    provider_trade_no: text("provider_trade_no"),
    /** 收银台地址：未过期可直接复用，客服排查也看它 */
    pay_url: text("pay_url"),
    /**
     * 内购幂等键 = `"<platform>:<商店事务号>"`。**唯一**。
     * 商店的凭据可以重发（网络断了就重试），这条索引保证"同一笔钱只落一次单"。
     */
    iap_key: text("iap_key"),
    /** 创建请求 / 回调的原始报文 —— 出问题时唯一的证据 */
    raw_create: text("raw_create"),
    raw_notify: text("raw_notify"),
    /** 支付超时（TTL 60 分钟）；过期后**不再自动查单**，但回调到了仍会转 paid */
    expires_at: text("expires_at"),
    /**
     * 下一次该主动查单的时间；`NULL` = 不用查（已过期 / 没有查单接口的网关 /
     * 已经查到结果）。
     *
     * 退避曲线按**订单年龄**算（`payments/poll.ts` 的 `POLL_BACKOFF`）：
     * 前 10 分钟每 2 分钟、10–30 分钟每 5 分钟、30–60 分钟每 10 分钟，之后停 ——
     * 一单约 12 次，而不是每 2 分钟死查到 TTL（30 次）。
     */
    next_poll_at: text("next_poll_at"),
    /**
     * 用户侧回跳页/refresh 的**查询冷却**（ISO 时间）。
     * 与 `next_poll_at` 刻意分开：cron 的排期不能把“用户刚付完想马上看结果”挡掉；
     * cron 也不读这个字段。
     */
    return_poll_at: text("return_poll_at"),
    /** 这一单我们主动问过网关几次（后台可见："确认过 8 次"） */
    poll_attempts: integer("poll_attempts").notNull().default(0),
    /** pending | paid | provisioning | active | expired | closed | refunded */
    status: text("status").notNull().default("pending"),
    /** 生效后回填 */
    subscription_id: integer("subscription_id"),
    refunded_minor: integer("refunded_minor").notNull().default(0),
    voided_at: text("voided_at"),
    /** refund_and_void | refund_only */
    refund_mode: text("refund_mode"),
    refund_reason: text("refund_reason"),
    paid_at: text("paid_at"),
    provisioned_at: text("provisioned_at"),
    provision_attempts: integer("provision_attempts").notNull().default(0),
    provision_error: text("provision_error"),
    /**
     * 这一单落账时该用哪种写法：`new` | `renewal` | `upgrade` | `addon`。
     *
     * 为什么必须存：cron 重试时只看得到订单，而"续订只写到期日、加量只写余额"必须与
     * 第一次落账给出的写法一致——否则重试会把平台余额写回满额（见 `platform/provision.ts`
     * 的 `patchParams`）。`NULL`（存量单）= 按 `new` 处理，与旧行为一致。
     */
    provision_action: text("provision_action"),
    note: text("note"),
    /** 后台操作人（自助下单为空） */
    operator: text("operator"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_orders_customer").on(t.customer_id, t.id),
    // 查单泵的取数索引：`status='pending' AND next_poll_at <= now`
    index("idx_orders_poll").on(t.status, t.next_poll_at),
    // 内购幂等：同一笔商店交易只能落一次单（重复提交返回同一个 order_code）
    uniqueIndex("uq_orders_iap_key").on(t.iap_key),
    index("idx_orders_status").on(t.status, t.created_at),
    /** 兜底 cron 扫 `pending` + 按网关看健康度 */
    index("idx_orders_gateway").on(t.gateway_id, t.status),
  ],
);

/**
 * 退款明细：一张订单可以退多次（部分退款），`orders.refunded_minor` 是缓存和。
 * 每次退款都独立留痕，便于对账与审计。
 */
export const refunds = sqliteTable(
  "refunds",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    order_id: integer("order_id").notNull(),
    amount_minor: integer("amount_minor").notNull(),
    /** refund_and_void | refund_only */
    mode: text("mode").notNull(),
    reason: text("reason"),
    operator: text("operator").notNull(),
    at: text("at").notNull(),
    /** 渠道退款单号 */
    channel_refund_id: text("channel_refund_id"),
    /** pending | done | failed */
    status: text("status").notNull().default("done"),
  },
  (t) => [index("idx_refunds_order").on(t.order_id, t.id)],
);

/**
 * 管理员调整：**不产生售卖、只是修正**的权益变更（domain.md §1 / I1）。
 *
 * 例：补 20GB、延 3 天、改设备数。以 `field/before/after` 存差分，
 * `platform_applied_at` 记录是否已投影到 cf-api（失败可重试）。
 */
export const adjustments = sqliteTable(
  "adjustments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customer_id: integer("customer_id").notNull(),
    subscription_id: integer("subscription_id"),
    at: text("at").notNull(),
    /** 语义字段：`days` | `gb`（增量）｜ `licence_limit` | `line_ids`（绝对值） */
    field: text("field").notNull(),
    delta: text("delta"),
    before_value: text("before_value"),
    after_value: text("after_value"),
    reason: text("reason").notNull(),
    operator: text("operator").notNull(),
    platform_applied_at: text("platform_applied_at"),
    platform_error: text("platform_error"),
  },
  (t) => [
    index("idx_adjustments_customer").on(t.customer_id, t.id),
    index("idx_adjustments_sub").on(t.subscription_id, t.id),
  ],
);

// ─────────────────────────────────────────────────────────────
// 促销（`docs/promotion.md`，对外承诺见 `clients.md` §2.9）
// ─────────────────────────────────────────────────────────────

/**
 * 促销活动 = **规则层**。一个活动一行；`code` 为空表示"自动生效"。
 *
 * 只有两种收益：`amount`（减 N 分）、`percent`（减 N%）。
 * 不在这里存"送几天/送几 GB"—— 那是奖励侧的事（`referrer_reward_type`），
 * **折扣与赠送必须分开记账**（promotion.md §4 不变量 1）。
 */
export const promotions = sqliteTable(
  "promotions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /**
     * 优惠券是否「不用码就生效」（契约 §2.9.7）。
     *
     * 以前靠 `code IS NULL` 推断，但码搬进 `promotion_codes` 之后
     * 所有活动都“没有 code”了，必须显式声明。礼包 / 邀请恒为 0。
     */
    auto_apply: integer("auto_apply").notNull().default(0),
    /**
     * 活动名称。
     * - 优惠券：后台可见，不下发给用户（结账文案用角标）。
     * - 礼包：用户可见（「我的礼包」货架标题、领取快照、通知）。
     */
    name: text("name").notNull(),
    /** coupon（改金额） | gift（改权益） | referral（关系）—— 见 `clients.md` §2.9 */
    kind: text("kind").notNull().default("coupon"),
    /**
     * coupon 才有：amount（分） | percent（1–100，表示减掉的百分比）。
     * gift / referral 不靠它，但列是 NOT NULL，一律写 `amount` + 0。
     */
    benefit_type: text("benefit_type").notNull(),
    benefit_value: integer("benefit_value").notNull(),
    /**
     * kind=gift 的奖励项（JSON）：`{days, gb}`，可组合。
     * **两个维度互相独立**（天数只改到期日、GB 只改流量），且只在订阅本身有这项权益时
     * 生效 —— 无限期不收天数、不限量不收 GB。
     * **只改权益不改金额** —— 所以与 benefit_* 是两套账。
     * 刻意没有 device_limit：平台侧 `licence_limit` 建客户时固定、不可改。
     */
    rewards_json: text("rewards_json").notNull().default("{}"),
    /** 门槛：折扣前金额低于这个数就不适用（百分比券会击穿低价套餐，必须有） */
    min_subtotal_minor: integer("min_subtotal_minor").notNull().default(0),
    /** JSON 数组：`["period"]`；空数组 = 不限 */
    limit_plan_kinds: text("limit_plan_kinds").notNull().default("[]"),
    /** JSON 数组：指定套餐 id；空数组 = 不限 */
    limit_plan_ids: text("limit_plan_ids").notNull().default("[]"),
    /**
     * 人群：all | new | existing | expiring | expired | specific（契约 §2.9.6）。
     * 礼包不能用 `new`：礼包只加在已有订阅上，新客没有订阅，领不了。
     */
    audience: text("audience").notNull().default("all"),
    /** audience=expiring 时必填：到期前 N 天内（1–90） */
    audience_days: integer("audience_days"),
    /** 注册后 N 天内可用；NULL = 不限 */
    new_user_within_days: integer("new_user_within_days"),
    starts_at: text("starts_at"),
    ends_at: text("ends_at"),
    /** 全站总次数上限；NULL = 不限 */
    max_uses: integer("max_uses"),
    /** 每人最多用几次（0 = 谁都不能用，等于下线） */
    max_uses_per_customer: integer("max_uses_per_customer").notNull().default(1),
    /** 同一客户同一活动两次核销的最小间隔（小时）；NULL = 不限 */
    cooldown_hours: integer("cooldown_hours"),
    /**
     * 领取成功后**是否给用户发一封收据邮件**（1 = 发，0 = 不发，默认 0）。
     *
     * 默认不发：领取结果**同步返回**给客户端（弹窗里就有"已到账 +7 天"），
     * 邮件只会晚到且重复，还吃发信配额（那个配额是验证码的命脉）。
     * 需要留档的租户自己打开。
     */
    notify: integer("notify").notNull().default(0),
    /** 角标文案，如"限时 8 折"；NULL = 列表页不展示 */
    badge_label: text("badge_label"),
    /**
     * 礼包的**类型**：1 = 无码（上货架），0 = 有码（不上架，凭码兑换）。
     * 定向由 `audience='specific'` 决定，跟这个字段无关。
     * 券：自动券恒为 1（必须上墙），凭码券恒为 0。
     */
    visible: integer("visible").notNull().default(1),
    /** kind=referral：给推荐人的奖励类型 days | gb | none */
    referrer_reward_type: text("referrer_reward_type"),
    referrer_reward_value: real("referrer_reward_value"),
    /**
     * 旧字段：被邀请人的旧礼包卡。v24 起不再使用 —— 被邀请人的奖励是 `benefit_*` 首单优惠券；
     * 老数据的 referee 卡仍保留可领，但新活动不再发。
     */
    referee_reward_type: text("referee_reward_type"),
    referee_reward_value: real("referee_reward_value"),
    /** draft | active | ended */
    status: text("status").notNull().default("draft"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (t) => [index("idx_promotions_status").on(t.status, t.kind)],
);

/**
 * 「只给这几个客户」的名单（`audience = 'specific'` 时生效）。
 *
 * 单独建表而不是在活动上塞 JSON 数组：名单可能上千人，JSON 塞不下也没法索引，
 * 而这里的查询永远是「这个活动 + 这个客户」，一个复合主键就够。
 */
export const promotionTargets = sqliteTable(
  "promotion_targets",
  {
    promotion_id: integer("promotion_id").notNull(),
    customer_id: integer("customer_id").notNull(),
    created_at: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_promotion_targets").on(t.promotion_id, t.customer_id),
    index("idx_promotion_targets_customer").on(t.customer_id),
  ],
);

/**
 * 邀请关系 = **关系层**（唯一归因来源）。 *
 * 一人只能被邀请一次（`uq_referrals_customer`）。这里**不存钱**：
 * 奖励明细落 `redemptions`，本表只回答"谁拉了谁"。
 */
export const referrals = sqliteTable(
  "referrals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** 被邀请人 */
    customer_id: integer("customer_id").notNull(),
    referrer_id: integer("referrer_id").notNull(),
    /** 绑定那一刻命中的活动（可空：先绑关系，后上活动） */
    promotion_id: integer("promotion_id"),
    /** 绑定用的码（留证） */
    code: text("code").notNull(),
    /** 推荐人奖励发放时间；NULL = 还没发（通常是好友还没付首单） */
    rewarded_at: text("rewarded_at"),
    /** 实际发出的奖励：days | gb | none；NULL = 还没发 */
    reward_type: text("reward_type"),
    reward_value: real("reward_value"),
    created_at: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_referrals_customer").on(t.customer_id),
    index("idx_referrals_referrer").on(t.referrer_id),
  ],
);

/**
 * 推荐礼包 = **推荐人还没领的那份推荐礼包**（契约 `clients.md` §2.9.9）。
 *
 * v23 之前推荐人奖励是"好友付首单 ⇒ 立刻改推荐人的订阅"，两个问题：
 *   1. 推荐人根本不知道发生了什么（权益悄悄变了）；
 *   2. 它绕过了礼包那套「能不能收下」的判断，给不限量用户送 GB 会把
 *      不限量写成"20GB 上限"。
 *
 * 现在拆成两步：**先发一张卡**（本表），**推荐人自己点领取**才动订阅 ——
 * 与礼包走同一段发放代码（`promotions/reward.ts` → `subscriptions/entitlement.ts`）。
 *
 * 三态：`pending`（可领）→ `claiming`（发放中，5 分钟占位）→ `claimed`。
 * 占位不是为了性能，是为了防"两个设备同时点"发两份。
 */
export const referralRewards = sqliteTable(
  "referral_rewards",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** 一条邀请关系一份推荐人礼包；早期还有被邀请人卡（role=referee），新数据不再发 */
    referral_id: integer("referral_id").notNull(),
    /**
     * 卡的主人。列名沿用 `referrer_id`；早期双方各一张，v24 起只给推荐人发。
     */
    referrer_id: integer("referrer_id").notNull(),
    /** referrer | referee —— 与 `referral_id` 一起构成幂等键 */
    role: text("role").notNull().default("referrer"),
    /** 兑现时用的礼包活动 */
    promotion_id: integer("promotion_id").notNull(),
    /** 这张卡**配置**值多少（`{days,gb}`），与"实际到账"可能不同 */
    rewards_json: text("rewards_json").notNull(),
    /** 活动快照（名称/角标）：活动改名删除后，用户仍能看到"我领的是什么" */
    promotion_snapshot: text("promotion_snapshot"),
    /** pending | claiming | claimed */
    state: text("state").notNull().default("pending"),
    /** 占位时间；超过 5 分钟可被下一请求接管 */
    claiming_at: text("claiming_at"),
    claimed_at: text("claimed_at"),
    /** 兑现后写下的核销行（台账追溯） */
    redemption_id: integer("redemption_id"),
    /** **实际到账**的权益（不限量只收得下天数时，这里会比配置少） */
    granted_json: text("granted_json"),
    created_at: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_referral_rewards_referral").on(t.referral_id, t.role),
    index("idx_referral_rewards_referrer").on(t.referrer_id),
  ],
);

/**
 * 核销台账 = **"谁在哪个活动上用掉了一次名额"**（礼包的"领取事实"就在这里）。
 *
 * 三种核销来源，靠 `order_id` 区分：
 *   - 有 `order_id` ⇒ **支付时核销的优惠券/邀请奖励**（核销与购买是同一件事）
 *   - `order_id` 为 NULL ⇒ **没花钱领的礼包**（本来就没有订单）
 *
 * 发放分三步：**占位（`settled_at IS NULL`）→ 发放 → 回填**。
 * 为什么必须先占位："改了订阅但还没来得及记账"那一刻崩溃，重跑会把同一份额度
 * 再发一遍。占位行同样占 `(promotion_id, customer_id)` 这个唯一位，所以同一个人
 * 永远拿不到第二份。发不出去就删掉占位（否则他再也领不到）。
 *
 * 名额口径（两处不同，别混）：
 *   - **还用掉多少名额** = 数全部行（**包含占位**，否则并发会超发）
 *   - **我是不是已经领过** = 只数 `settled_at IS NOT NULL`
 */
export const redemptions = sqliteTable(
  "redemptions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    promotion_id: integer("promotion_id").notNull(),
    customer_id: integer("customer_id").notNull(),
    /** 支付时核销的那笔订单；礼包（没走购买流程）为 NULL */
    order_id: integer("order_id"),
    /**
     * 发放完成时间；`NULL` = **占位中**（已经占下这次核销，东西还没发完）。
     *
     * 不能拿 `order_id IS NULL` 当"占位中"：礼包本来就没有订单，
     * 那样会把每一条礼包核销都当成在飞。
     */
    settled_at: text("settled_at"),
    /**
     * 领取那一刻的活动快照（`{name,badge,rewards}`）。
     *
     * 凭证不能跟着活动改名/删库而变 —— 用户问"我领的是什么"，答案就在这一列。
     */
    promotion_snapshot: text("promotion_snapshot"),
    /** 用的是哪个批次码（`promotion_codes.id`）；用主码或系统发放时为 NULL */
    code_id: integer("code_id"),
    /** 这一单减免了多少（分）；纯赠送型记 0 */
    discount_minor: integer("discount_minor").notNull().default(0),
    /** 这次核销顺带发放了什么（如推荐人奖励），JSON */
    granted_json: text("granted_json"),
    created_at: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_redemptions_order_promo").on(t.promotion_id, t.order_id),
    index("idx_redemptions_customer").on(t.customer_id),
    index("idx_redemptions_promotion").on(t.promotion_id),
    // 批次码的用量 = 数这里有多少行；不另存 used_count，避免两份数对不上
    index("idx_redemptions_code").on(t.code_id),
    // 同一个码，同一个人只能核销一次（码级去重，比"每人每活动 1 次"更贴语义）。
    // 自动发放时 code_id 为 NULL，SQLite 的唯一索引允许多个 NULL ⇒ 不影响那种情况。
    uniqueIndex("uq_redemptions_code_customer").on(t.code_id, t.customer_id),
    // **一个人对一个活动只能核销一次** —— 这是“每人每活动 1 次”
    // （`max_uses_per_customer` 恒为 1）从文档落到库上的形式，也是批量发放
    // 「重跑也不会双发」的最终阑门。占位行（`order_id IS NULL`）同样占这个唯一位。
    uniqueIndex("uq_redemptions_promo_customer").on(t.promotion_id, t.customer_id),
  ],
);

/**
 * 批次码（契约 §2.9.7）：一个活动下可以生成 N 个码，一码一人。
 *
 * 为什么需要这张表（而不是多加几个 `promotions.code`）：
 * 一码一人 / 按码统计用量 / 单独作废某个码 —— 这些都要求码本身是一行数据。
 * `promotions.code` 继续作为“主码”（单码活动），两者共存：
 * 查找时**先看主码，再看这张表**。
 *
 * 用量不存 `used_count`，而是数 `redemptions.code_id` —— 单一事实来源。
 */
export const promotionCodes = sqliteTable(
  "promotion_codes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    promotion_id: integer("promotion_id").notNull(),
    code: text("code").notNull().unique(),
    /** 同一次生成的批次（导出 / 整批作废用） */
    batch_id: text("batch_id"),
    /** 这个码能用几次（一码一人 = 1） */
    max_uses: integer("max_uses").notNull().default(1),
    /** active | revoked */
    status: text("status").notNull().default("active"),
    /** 码自己的过期时间（NULL = 跟随活动） */
    expires_at: text("expires_at"),
    /** 备注：发给谁 / 哪个渠道 */
    note: text("note"),
    created_at: text("created_at").notNull(),
  },
  (t) => [
    index("idx_promotion_codes_promotion").on(t.promotion_id),
    index("idx_promotion_codes_batch").on(t.batch_id),
  ],
);

/**
 * 支付网关 = **一条能收钱的配置**（`docs/payments.md`）。
 *
 * 三个词分清楚：
 *   - **支付方式** `payment_method`（用户视角：支付宝/微信/PayPal/Stripe）—— 存在订单上；
 *   - **服务商** 用户既看不到也不需要知道：租户配几条网关，就有几家服务商；
 *   - **网关** 就是这一行，可以同方式多条按 `priority` 兜底。
 *
 * `driver` 决定"怎么和它说话"，同时也决定 App 里怎么显示（不需要再单独存一个
 * 类型字段 —— 能推导的东西不存第二份）：
 *   - `epay_v1`：易支付协议族（内置一份映射，租户只填 endpoint/pid/key）；
 *   - `generic_json_v1`：任意私有协议（租户/AI 填 `mapping`）；
 *   - `stripe` / `paypal`：品牌 PSP，独立薄 driver（OAuth/二次 capture 不属于映射）；
 *   - `manual`：对公转账，人工确认；
 *   - `mock`：**自带的测试网关**（`docs/payments.md` §5.3），不连真实渠道，
 *     只用强制非空白名单隔离（环境开关已移除）。
 *
 * 判据（`docs/payments.md` §6）：**签名能在本地一次算完 → 映射；否则 → driver**。
 *
 * 不变量：**只有 `status = 'live'` 才参与路由**；`live` 之前必须用真实测试支付
 * （`orders` 里 `plan_id IS NULL` 的那条）验证过签名与回调。
 */
export const paymentGateways = sqliteTable(
  "payment_gateways",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** epay_v1 | generic_json_v1 | stripe | paypal | manual */
    driver: text("driver").notNull(),
    /** 后台显示名（例："支付宝-主号"）—— **永远不会出现在用户界面** */
    name: text("name").notNull(),
    /** 收银台 / API 根地址 */
    endpoint: text("endpoint"),
    /**
     * PayPal 专属：sandbox | live；新建默认 sandbox，历史 null 也按 sandbox。
     * 同一部署内可以同时存在 sandbox 与 live 两条 PayPal 网关。
     */
    paypal_env: text("paypal_env"),
    /** 商户号 / app_id / client_id */
    merchant_id: text("merchant_id"),
    /**
     * 加密后的密钥（AES-GCM，主密钥在 Worker secret `APP_SECRET`）。
     * 明文密钥**不入库、不进日志**；列表/详情不返回，管理员可显式查看当前值（审计）。
     */
    secret_enc: text("secret_enc"),
    /**
     * 加密后的 **webhook 凭据**（AES-GCM，同一把 `APP_SECRET`）：
     *   - Stripe：`whsec_...`（后台 endpoint 的 signing secret）
     *   - PayPal：`WH-...`（后台 webhook id，不是密钥，但统一加密存）
     * 只有 Stripe/PayPal 用；映射类网关的验签密钥仍是 `secret_enc`。
     */
    webhook_enc: text("webhook_enc"),
    /** 这条网关支持的支付方式：`["alipay","wechat"]` */
    methods: text("methods").notNull().default("[]"),
    /**
     * 账户相关的通道号/渠道号：支付方式 → 厂商渠道号。
     * 这是**网关实例值**，不属于协议模板/映射。
     */
    channel_codes: text("channel_codes"),
    /** 自定义协议映射 JSON —— 只有 `custom`（generic_json_v1）需要 */
    mapping: text("mapping"),
    /** 同一方式多条网关时，数字小的先试；失败自动降级到下一 条 */
    priority: integer("priority").notNull().default(100),
    /** draft | live | disabled */
    status: text("status").notNull().default("draft"),
    /**
     * 客户白名单（JSON 数组，邮箱小写）。`null` / 空数组 = **不限**。
     *
     * 两个用途：
     *   1. `driver = 'mock'` 时**必须非空**才能 `live` —— 否则等于向所有真实用户
     *      免费开通（两道闸门的第二道，见 `docs/payments.md` §5.3）；
     *   2. 真实网关的**灰度发布**：新渠道先只给几个老用户体验。
     */
    allowed_emails: text("allowed_emails"),
    /** 网关结算币种（如 CNY / USD） */
    currency: text("currency").notNull().default("CNY"),
    /** 1 单位网关币种 = X CNY；CNY 网关固定 1 */
    fx_rate: real("fx_rate").notNull().default(1),
    /** 测试支付金额（网关币种，最小单位） */
    test_amount_minor: integer("test_amount_minor").notNull().default(100),
    /** 测试状态：创建 / 查单 / 回调（回调可选） */
    test_create_ok_at: text("test_create_ok_at"),
    test_query_ok_at: text("test_query_ok_at"),
    test_callback_ok_at: text("test_callback_ok_at"),
    /** 1 = 测试通过还要求回调正常；0 = 回调可选 */
    test_require_callback: integer("test_require_callback").notNull().default(0),
    /** 测试通过时绑定的配置 hash；任何集成字段变更都会失效 */
    tested_config_hash: text("tested_config_hash"),
    /** 最近一次成功的测试支付（`orders.id`，那条订单 `plan_id IS NULL`） */
    last_test_order_id: integer("last_test_order_id"),
    last_ok_at: text("last_ok_at"),
    last_error: text("last_error"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (t) => [index("idx_gateways_route").on(t.status, t.priority)],
);

// ─────────────────────────────────────────────────────────────
// 类型导出
// ─────────────────────────────────────────────────────────────

export type Order = typeof orders.$inferSelect;
export type NewOrder = typeof orders.$inferInsert;
export type Refund = typeof refunds.$inferSelect;
export type Adjustment = typeof adjustments.$inferSelect;
export type PaymentGateway = typeof paymentGateways.$inferSelect;
export type SubscriptionRow = typeof platformSubscriptions.$inferSelect;
export type PlanRow = typeof plans.$inferSelect;
export type Customer = typeof customers.$inferSelect;
export type PromotionRow = typeof promotions.$inferSelect;
export type NoticeRow = typeof notices.$inferSelect;
export type ReferralRow = typeof referrals.$inferSelect;
export type RedemptionRow = typeof redemptions.$inferSelect;
export type PromotionTargetRow = typeof promotionTargets.$inferSelect;
export type PromotionCodeRow = typeof promotionCodes.$inferSelect;

/**
 * **发布记录**（append-only，每次发布一行）。**版本号以这张表为准**，KV 里的指针只是
 * "现在服务哪一版"（契约 `site-studio.md` §0.1.3）。
 *
 * 一次发布 = 一份模板 + 用它渲染出来的产物。两张 sha 都记在这里，于是：
 *
 *   · `template_sha` 回答"这一版的源文件是什么" —— DO 被清后据此重建工作区；
 *   · `artifact_sha` 回答"这一版渲染出来是什么" —— 与发布时的预览指纹对齐；
 *   · `default_template_sha` 是血缘戳：这个站最初是从哪个默认模板长出来的（默认模板本身不版本化）。
 *
 * 为什么不用单行改指针：回滚需要知道"历史上有过哪些 n"，否则有人手滑指向一个从未
 * 发布过的版本，站点会 404 而无从排查。
 */
export const siteReleases = sqliteTable(
  "site_releases",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** 托管分片一个库可能服务多个租户；自部署时恒为一个租户 */
    tenant_id: text("tenant_id").notNull().default(""),
    /** 租户内自增，从 1 起；对外是 `v<seq>`。**唯一版本号来源** */
    seq: integer("seq").notNull(),
    /** 模板（内容寻址）：`sha256:<hex>`，存 `tpl/<hex>/files/` */
    template_sha: text("template_sha").notNull(),
    /** 渲染后的产物指纹（契约 §5.1 的算法，两侧同一份） */
    artifact_sha: text("artifact_sha").notNull(),
    /** 血缘：建站时的默认模板内容指纹（默认模板不版本化，只有这一个戳） */
    default_template_sha: text("default_template_sha").notNull().default(""),
    files: integer("files").notNull(),
    bytes: integer("bytes").notNull(),
    /** 幂等键：studio 用渲染后全部文件的 `contentSha`；同键重复发布返回已有 seq */
    idem_key: text("idem_key").notNull().default(""),
    /** 触发者（管理员邮箱 / `studio`）；审计用 */
    created_by: text("created_by"),
    created_at: text("created_at").notNull(),
  },
  (t) => ({
    uqTenantSeq: uniqueIndex("uq_site_releases_tenant_seq").on(t.tenant_id, t.seq),
    idxTenantTemplate: index("idx_site_releases_tenant_template").on(t.tenant_id, t.template_sha),
  }),
);

/**
 * 指针变更记录（审计）。**回滚不产生新版本**，所以"线上曾经变过"只能靠这张表回答；
 * 少了它，事后查不出"谁在什么时候把线上从 v3 切回 v2"（契约 §0.1.3）。
 */
export const sitePointerLog = sqliteTable(
  "site_pointer_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tenant_id: text("tenant_id").notNull().default(""),
    /** 切换前线上是哪一次发布；从没发布过时为空 */
    from_seq: integer("from_seq"),
    /** 切换后线上是哪一次发布 */
    to_seq: integer("to_seq").notNull(),
    /** `publish` / `rollback` */
    reason: text("reason").notNull(),
    created_by: text("created_by"),
    created_at: text("created_at").notNull(),
  },
  (t) => ({
    idxTenantAt: index("idx_site_pointer_log_tenant_at").on(t.tenant_id, t.created_at),
  }),
);

/**
 * 站点品牌设置（一行一个租户）。**发布时**把这些值烘焙进产物，运行时不再回填
 * （`clever-vpn-docs/docs/contracts/clients.md` §0.1）。
 *
 * 为什么单开一张表而不是塞进 settings 的 key-value：
 * 这些字段有明确语义与校验（主色必须是 #rrggbb、名称有长度上限），混进通用 KV
 * 就没人管边界了。
 */
export const siteSettings = sqliteTable("site_settings", {
  /** 只有一个租户，用固定主键 1 */
  id: integer("id").primaryKey(),
  /**
   * **全部设置：单行 JSON**。键 = 模板里写的路径（`site.hero.title` …），
   * 与模板包的 `data.schema.json` 同构（standards/site-template.md §3）。
   *
   * 为什么不是一个字段一列：字段集合由模板声明，列式会一直加列。
   */
  values: text("values").notNull().default("{}"),
  /**
   * **集合：也是单列 JSON**，形状 `{ downloads: DownloadItem[] }`。
   *
   * 与 `values` 分开的理由：设置是"一个路径一个值"，集合是"一个路径一张表"，
   * 校验规则与后台控件都不一样（键值对 vs 增删行）。但仍在**同一行**——
   * 保存要原子（发布时两份一起烘焙），乐观锁也只该有一个号。
   */
  collections: text("collections").notNull().default("{}"),
  /** 乐观锁：每次写 +1。CRM 后台与 studio 都能改，`PUT` 带 `if_rev`，不匹配返 409 */
  rev: integer("rev").notNull().default(0),
  updated_at: text("updated_at").notNull().default(""),
});

/**
 * 租户的站点资产（logo / 内容图 / 图标原图）。**字节在 R2，这里只有元数据。**
 *
 * 为什么资产归 CRM 而不是 studio：studio 是通用编辑器，它的存储只是缓存（草稿可丢
 * 可弃）；资产是租户的财产，要跨草稿、跨发布版本、跨编辑器重装活下来。而且只有
 * CRM 知道"这一版线上站点引用了哪几张图"。
 *
 * 与草稿分开的第二层理由：重置草稿绝不能删掉租户的 logo。
 *
 * `sha256` 是内容的指纹，R2 的 key 里就带它（同内容只存一份）；但也保留 `id`，
 * 因为模板里引用的是 `asset://<id>` —— 换图换 id 会让引用失效，换内容则不需要。
 */
export const siteAssets = sqliteTable("site_assets", {
  /** `a_<12 hex>`；模板里写 `asset://<id>` */
  id: text("id").primaryKey(),
  tenant_id: text("tenant_id").notNull(),
  /** `icon` | `logo` | `content`（界面分类用，不参与校验） */
  kind: text("kind").notNull().default("content"),
  /** 原始文件名，仅用于界面展示 */
  name: text("name").notNull().default(""),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull().default(0),
  sha256: text("sha256").notNull(),
  /**
   * 一句话说明这张图是什么（"深色主题的客户端主界面截图"）。
   *
   * 契约 `site-assets.md` §7 把它列为**必需品**：AI 只拿到 id/尺寸时无法决定排版
   * 该放哪张。空串表示还没写。
   */
  description: text("description").notNull().default(""),
  /** 像素宽高（0 = 没解出来）。**已不用**：尺寸改由浏览器侧读 `naturalWidth` */
  width: integer("width").notNull().default(0),
  height: integer("height").notNull().default(0),
  created_at: text("created_at").notNull().default(""),
  /** 软删除：已发布的版本还在引用它，硬删会让线上开天窗 */
  deleted_at: text("deleted_at"),
});

// ─────────────────────────────────────────────────────────────
// 平台对接（cf-api 凭据）
// ─────────────────────────────────────────────────────────────

/**
 * cf-api 对接凭据 —— **单行**（`id = 1`）。
 *
 * 为什么要进库而不是 Worker secret：托管分片一个 Worker 服务多个租户，
 * 部署级 secret 在模型上就是错的（每个租户的 token 不同）。自部署也一样用它，
 * 这样"换个 token"是后台点两下，不是重跑一次 `wrangler secret put`。
 *
 * `token_enc` 一定是密文（`v1:<base64>`，AES-GCM，主密钥 `APP_SECRET`）。
 * 读取时若发现是**明文**（SaaS 开通时直接写进来、或手工 seed），自动加密后回写
 * —— 见 `src/platform/creds.ts`。选这个方案而不是"拒绝读明文"，是因为
 * "把 token 写进租户 D1" 那条路本来就没法在写入侧拿到主密钥。
 */
export const cfApi = sqliteTable("cf_api", {
  /** 恒为 1：这是配置，不是列表 */
  id: integer("id").primaryKey(),
  /** 平台基址；空 = 用 `env.CF_API_BASE`，再空 = `https://api.clever-vpn.org` */
  base_url: text("base_url").notNull().default(""),
  /** 租户 API Token 的密文（`v1:...`） */
  token_enc: text("token_enc").notNull().default(""),
  /** 最近一次联通成功的时间（ISO-8601） */
  verified_at: text("verified_at"),
  /** 最近一次失败原因；成功后清空 */
  last_error: text("last_error"),
  _updated_at: text("_updated_at").notNull().default(""),
});

// ─────────────────────────────────────────────────────────────
// 站点模板与发布（studio ⇄ CRM 契约，契约 `site-studio.md` §5 / §7 / §9）
// ─────────────────────────────────────────────────────────────

