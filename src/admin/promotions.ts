/**
 * 管理后台：促销 `/api/admin/promotions*`
 *
 * 与套餐一样，这里是**促销的唯一写入口**：App 与官网只读结果（`/plans`、`/quote`、`/me`）。
 *
 * 状态机只有三态，且**不能在 PATCH 里改**（防止误把草稿发出去）：
 *   `draft` → `active`（publish）→ `ended`（end）
 *
 * 为什么不做"券包 / 批量生成码"：见 `docs/promotion.md` §1。要定向给某个人优惠，
 * 建一个 `visible=0` 的活动把码单独发给他即可。
 */

import {
  AUDIENCES,
  PROMOTION_COLUMNS,
  hasRewards,
  normalizeRewards,
  promoBadgeText,
  rowToPromotion,
} from "../promotions/model";
import { claimGiftFor } from "../promotions/gift";
import { generateCodes, listCodes, revokeCode } from "../promotions/codes";

import type { Env } from "../env";
import type { GiftRewards, Promotion, PromotionRow } from "../promotions/model";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

const fail = (status: number, error: string, message?: string): Response =>
  json(message ? { error, message } : { error }, status);

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

async function audit(env: Env, actor: string, action: string, target: string, detail?: unknown): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(new Date().toISOString(), actor, action, target, detail === undefined ? null : JSON.stringify(detail))
    .run();
}

const PLAN_KINDS = new Set(["period", "traffic", "addon"]);

/** 输入 → 归一后的字段；错误一次性全返回（后台表单喜欢一次看全） */
export function validate(input: Record<string, unknown>): { ok: true; value: PromotionInput } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

  const name = str(input.name);
  if (!name) errors.push("name 必填");
  if (name.length > 60) errors.push("name 太长（≤60）");

  const kind = str(input.kind) || "coupon";
  if (!["coupon", "gift", "referral"].includes(kind)) errors.push("kind 只能是 coupon / gift / referral");
  /** 邀请只有"被邀请人首单优惠券 + 推荐人推荐礼包"；人群/范围/时间/名额/被邀请人礼包都不再生效 */
  const isReferral = kind === "referral";

  // v18：码不再手填（由 `POST /promotions/{id}/codes` 生成）。
  // `auto_apply` 只对优惠券有意义：不用码、打开就生效。
  const autoApply = kind === "coupon" && input.auto_apply === true;

  const benefitType = str(input.benefit_type) || "amount";
  if (benefitType !== "amount" && benefitType !== "percent") {
    errors.push("benefit_type 只能是 amount 或 percent");
  }
  const benefitValue = num(input.benefit_value) ?? 0;
  // 礼包不涉及金额（只改权益），所以不校验 benefit_*
  if (kind !== "gift") {
    if (benefitType === "percent") {
      if (!(benefitValue >= 1 && benefitValue <= 100)) errors.push("percent 的 benefit_value 必须在 1–100");
    } else if (!(benefitValue > 0)) {
      errors.push("amount 的 benefit_value 必须 > 0（单位：分）");
    }
  }

  // ── 礼包的奖励项与人群（契约 §2.9.6）──
  const rewards = normalizeRewards(input.rewards);
  if (kind === "gift" && !hasRewards(rewards)) errors.push("礼包至少要送一项：天数 / 流量 GB");

  // 收据邮件**默认不发**：领取结果同步显示在那一屏，邮件只会晚到且重复，
  // 还吃发信配额（那个配额是验证码的命脉）。要留档的租户自己打开。
  const notify = input.notify === true;

  const audience = str(input.audience) || "all";
  if (!(AUDIENCES as readonly string[]).includes(audience)) {
    errors.push(`audience 只能是 ${AUDIENCES.join(" / ")}`);
  }
  const audienceDays = input.audience_days === null || input.audience_days === undefined
    ? null
    : num(input.audience_days);
  if (audience === "expiring") {
    if (audienceDays === null || !(audienceDays >= 1 && audienceDays <= 90)) {
      errors.push("audience=expiring 时必须填 audience_days（1–90）");
    }
  } else if (audienceDays !== null) {
    errors.push("只有 audience=expiring 才用 audience_days");
  }
  const cooldownHours = input.cooldown_hours === null || input.cooldown_hours === undefined
    ? null
    : num(input.cooldown_hours);
  if (cooldownHours !== null && !(cooldownHours >= 0)) errors.push("cooldown_hours 不能为负");

  const minSubtotal = num(input.min_subtotal_minor) ?? 0;
  if (minSubtotal < 0) errors.push("min_subtotal_minor 不能为负");

  const kindsRaw = Array.isArray(input.limit_plan_kinds) ? input.limit_plan_kinds : [];
  const kinds = kindsRaw.map((v) => str(v)).filter(Boolean);
  if (kinds.some((k) => !PLAN_KINDS.has(k))) errors.push("limit_plan_kinds 只能含 period / traffic / addon");

  const idsRaw = Array.isArray(input.limit_plan_ids) ? input.limit_plan_ids : [];
  const ids = idsRaw.map((v) => str(v)).filter(Boolean);

  const maxUsesRaw = num(input.max_uses);
  // 留空 = 不限；填了就必须 ≥ 1（0 和负数不允许 —— “0 单”不是不限，是没有意义）
  if (maxUsesRaw !== null && maxUsesRaw <= 0) {
    errors.push("总名额留空表示不限；要限制就填大于 0 的整数");
  }
  // **总名额只对礼包有意义**（0 元权益，先到先得，抢完只是"来晚了"）。
  // 券一律不设总名额：抢完会让价格回升，等价于"看到 12、付 15"（契约 §2.9.3）。
  if (kind !== "gift" && maxUsesRaw !== null) {
    errors.push("只有礼包设总名额；券不限量（要限时就设时间窗，每人 1 次是固定的）");
  }
  const maxUses = kind === "gift" ? maxUsesRaw : null;
  // 每人每活动固定 1 次（契约 §2.9.7）：同一人反复用同一个优惠违背营销语义，
  // 也让"核销次数 = 触达人数"这条报表口径失效。
  const perCustomer = 1;

  const startsAt = str(input.starts_at) || null;
  const endsAt = str(input.ends_at) || null;
  if (startsAt && Number.isNaN(Date.parse(startsAt))) errors.push("starts_at 不是合法时间");
  if (endsAt && Number.isNaN(Date.parse(endsAt))) errors.push("ends_at 不是合法时间");
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    errors.push("ends_at 必须晚于 starts_at");
  }

  const rewardType = str(input.referrer_reward_type) || "none";
  if (!["days", "gb", "none"].includes(rewardType)) errors.push("referrer_reward_type 只能是 days / gb / none");
  const rewardValue = num(input.referrer_reward_value) ?? 0;
  if (kind === "referral" && rewardType !== "none" && !(rewardValue > 0)) {
    errors.push("推荐人奖励必须 > 0（days 或 gb）");
  }
  // 被邀请人的奖励 = 首单优惠券（benefit_*），不再另发推荐礼包。
  // 老数据里残留的 referee_reward_* 一律忽略并清空。

  // ── 站内展示（契约 §2.9.3，v19）──
  // 自动券没有码、没有入口，定价页是它**唯一**的曝光位：不写角标等于隐形券。
  const badgeLabel = str(input.badge_label) || null;
  if (autoApply && !badgeLabel) {
    errors.push("自动生效的券必须有角标文案（用户只能通过它在定价页看到这个活动）");
  }
  if (isReferral && !badgeLabel) {
    errors.push("邀请活动必须有角标文案（被邀请人在定价页/结账页靠它认出邀请优惠）");
  }
  // **自动券必然上墙**（契约 §2.9.3）：价格变了必须同时给出"凭什么"，否则就是暗改价。
  // 所以券没有"隐藏但仍生效"这种状态 —— 租户想停就结束活动。
  // 凭码券不进定价页（站外分发）；礼包按租户选：勾着 = 够格的人都看得到货架，
  // 不勾 = 只出现在被点名那位客户的货架上（`audience='specific'`，见 gift.ts）。
  // 邀请不是货架活动；visible 对它没有意义，恒为 1
  const visible = isReferral ? true : kind === "gift" ? input.visible !== false : kind === "coupon" && autoApply;

  if (errors.length) return { ok: false, errors };

  return {
    ok: true,
    value: {
      auto_apply: autoApply,
      name,
      kind: kind as Promotion["kind"],
      benefit_type: benefitType as Promotion["benefit_type"],
      // 礼包不打折；邀请的 benefit_* 是**被邀请人首单折扣**
      benefit_value: kind === "gift" ? 0 : Math.round(benefitValue),
      min_subtotal_minor: isReferral ? 0 : Math.round(minSubtotal),
      limit_plan_kinds: isReferral ? [] : (kinds as Promotion["limit_plan_kinds"]),
      limit_plan_ids: isReferral ? [] : ids,
      rewards: isReferral ? { days: 0, gb: 0 } : rewards,
      notify: isReferral ? false : notify,
      audience: isReferral ? "new" : (audience as Promotion["audience"]),
      audience_days: isReferral
        ? null
        : audience === "expiring"
          ? Math.round(audienceDays ?? 7)
          : null,
      cooldown_hours: isReferral ? null : cooldownHours === null ? null : Math.round(cooldownHours),
      new_user_within_days: isReferral ? null : num(input.new_user_within_days),
      starts_at: isReferral ? null : startsAt,
      ends_at: isReferral ? null : endsAt,
      max_uses: isReferral ? null : maxUses === null ? null : Math.round(maxUses),
      max_uses_per_customer: Math.round(perCustomer),
      badge_label: badgeLabel,
      visible: visible ? 1 : 0,
      referrer_reward_type: kind === "referral" ? rewardType : null,
      referrer_reward_value: kind === "referral" && rewardType !== "none" ? rewardValue : null,
      referee_reward_type: null,
      referee_reward_value: null,
    },
  };
}

interface PromotionInput {
  auto_apply: boolean;
  name: string;
  kind: Promotion["kind"];
  benefit_type: Promotion["benefit_type"];
  benefit_value: number;
  min_subtotal_minor: number;
  limit_plan_kinds: Promotion["limit_plan_kinds"];
  limit_plan_ids: string[];
  rewards: GiftRewards;
  notify: boolean;
  audience: Promotion["audience"];
  audience_days: number | null;
  cooldown_hours: number | null;
  new_user_within_days: number | null;
  starts_at: string | null;
  ends_at: string | null;
  max_uses: number | null;
  max_uses_per_customer: number;
  badge_label: string | null;
  visible: number;
  referrer_reward_type: string | null;
  referrer_reward_value: number | null;
  referee_reward_type: string | null;
  referee_reward_value: number | null;
}

export async function insertPromotion(env: Env, input: PromotionInput, status: "draft" | "active"): Promise<number> {
  const now = new Date().toISOString();
  const res = await env.DB.prepare(
    `INSERT INTO promotions (auto_apply, name, kind, benefit_type, benefit_value, min_subtotal_minor,
       limit_plan_kinds, limit_plan_ids, rewards_json, notify,
       audience, audience_days, cooldown_hours,
       new_user_within_days, starts_at, ends_at, max_uses, max_uses_per_customer, badge_label, visible,
       referrer_reward_type, referrer_reward_value, referee_reward_type, referee_reward_value,
       status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      input.auto_apply ? 1 : 0, input.name, input.kind, input.benefit_type, input.benefit_value,
      input.min_subtotal_minor, JSON.stringify(input.limit_plan_kinds),
      JSON.stringify(input.limit_plan_ids), JSON.stringify(input.rewards),
      input.notify ? 1 : 0,
      input.audience, input.audience_days, input.cooldown_hours,
      input.new_user_within_days, input.starts_at, input.ends_at, input.max_uses,
      input.max_uses_per_customer, input.badge_label, input.visible,
      input.referrer_reward_type, input.referrer_reward_value,
      input.referee_reward_type, input.referee_reward_value, status, now, now,
    )
    .run();
  return Number(res.meta.last_row_id ?? 0);
}

async function updatePromotion(env: Env, id: number, input: PromotionInput): Promise<void> {
  await env.DB.prepare(
    `UPDATE promotions SET auto_apply = ?, name = ?, kind = ?, benefit_type = ?, benefit_value = ?,
       min_subtotal_minor = ?, limit_plan_kinds = ?, limit_plan_ids = ?, rewards_json = ?,
       notify = ?,
       audience = ?, audience_days = ?, cooldown_hours = ?,
       new_user_within_days = ?, starts_at = ?, ends_at = ?, max_uses = ?, max_uses_per_customer = ?,
       badge_label = ?, visible = ?, referrer_reward_type = ?, referrer_reward_value = ?,
       referee_reward_type = ?, referee_reward_value = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(
      input.auto_apply ? 1 : 0, input.name, input.kind, input.benefit_type, input.benefit_value,
      input.min_subtotal_minor, JSON.stringify(input.limit_plan_kinds),
      JSON.stringify(input.limit_plan_ids), JSON.stringify(input.rewards),
      input.notify ? 1 : 0,
      input.audience, input.audience_days, input.cooldown_hours,
      input.new_user_within_days, input.starts_at, input.ends_at, input.max_uses,
      input.max_uses_per_customer, input.badge_label, input.visible,
      input.referrer_reward_type, input.referrer_reward_value,
      input.referee_reward_type, input.referee_reward_value,
      new Date().toISOString(), id,
    )
    .run();
}

/** 后台视图 = 行本身 + 已核销次数（判断"这个活动还有没有名额"） */
function view(
  row: PromotionRow,
  uses?: number,
  codeStats?: { codes: number; active: number; capacity: number | null },
  referralStats?: {
    bound: number;
    first_paid: number;
    gifts_pending: number;
    gifts_claimed: number;
  },
): Record<string, unknown> {
  const promo = rowToPromotion(row);
  return {
    id: promo.id,
    auto_apply: promo.auto_apply,
    name: promo.name,
    kind: promo.kind,
    benefit_type: promo.benefit_type,
    benefit_value: promo.benefit_value,
    min_subtotal_minor: promo.min_subtotal_minor,
    limit_plan_kinds: promo.limit_plan_kinds,
    limit_plan_ids: promo.limit_plan_ids,
    rewards: promo.rewards,

    notify: promo.notify,
    audience: promo.audience,
    audience_days: promo.audience_days,
    cooldown_hours: promo.cooldown_hours,
    new_user_within_days: promo.new_user_within_days,
    starts_at: promo.starts_at,
    ends_at: promo.ends_at,
    max_uses: promo.max_uses,
    max_uses_per_customer: promo.max_uses_per_customer,
    badge_label: promo.badge_label,
    // 用户在定价页真正看到的那句话（含系统生成的人群前缀），后台只能预览、不能改
    badge_label_full: promoBadgeText(promo) || null,
    visible: promo.visible,
    referrer_reward_type: promo.referrer_reward_type,
    referrer_reward_value: promo.referrer_reward_value,
    referee_reward_type: promo.referee_reward_type,
    referee_reward_value: promo.referee_reward_value,
    status: promo.status,
    ...(uses === undefined ? {} : { uses }),
    ...(codeStats ? { code_stats: codeStats } : {}),
    ...(referralStats ? { referral_stats: referralStats } : {}),
  };
}



/**
 * **兼容旧流程**的码锁：旧版本允许"创建即发码"，所以草稿里可能已经有码。
 * 新流程（发布后才能发码）下，草稿永远没有码，发布即冻结整个规则；
 * PATCH 已经只对草稿开放，这个检查只用于保护历史数据里的承诺。
 *
 * （`cooldown_hours` 列保留但界面已撤掉：每人固定 1 次时它永不触发。）
 */
const LOCKED_LABELS: [keyof Promotion, string][] = [
  ["kind", "类型"],
  ["benefit_type", "优惠方式"],
  ["benefit_value", "力度"],
  ["rewards", "礼包内容"],
  ["min_subtotal_minor", "最低消费"],
  ["limit_plan_kinds", "适用套餐类型"],
  ["limit_plan_ids", "指定套餐"],
  ["auto_apply", "是否自动生效"],
];

async function lockedFields(
  env: Env,
  promotionId: number,
  current: Promotion,
  next: PromotionInput,
): Promise<string[]> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM promotion_codes WHERE promotion_id = ? AND status = 'active'`,
  )
    .bind(promotionId)
    .first<{ n: number }>();
  if (!Number(row?.n ?? 0)) return [];

  const incoming: Promotion = {
    ...current,
    kind: next.kind as Promotion["kind"],
    auto_apply: next.auto_apply,
    benefit_type: next.benefit_type as Promotion["benefit_type"],
    benefit_value: next.benefit_value,
    rewards: next.rewards,
    min_subtotal_minor: next.min_subtotal_minor,
    limit_plan_kinds: next.limit_plan_kinds,
    limit_plan_ids: next.limit_plan_ids,
  };

  const diffs: string[] = [];
  for (const [key, label] of LOCKED_LABELS) {
    if (JSON.stringify(current[key]) !== JSON.stringify(incoming[key])) diffs.push(label);
  }
  return diffs;
}

/**
 * @returns 命中时返回 Response；未命中返回 `null`（交给 router 继续匹配）
 */
export async function handleAdminPromotions(
  request: Request,
  env: Env,
  actor: string,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/admin/, "");
  const method = request.method;

  // ── 列表（带已核销次数）──
  if (method === "GET" && path === "/promotions") {
    const rows = await env.DB.prepare(
      `SELECT ${PROMOTION_COLUMNS} FROM promotions ORDER BY status, id DESC`,
    ).all<PromotionRow>();
    const counts = await env.DB.prepare(
      // 口径：**数全部行**（含"正在发放"的占位）。礼包核销没有订单，
      // 用 `order_id IS NOT NULL` 会把礼包全漏掉。
      `SELECT promotion_id, COUNT(*) AS n FROM redemptions GROUP BY promotion_id`,
    ).all<{ promotion_id: number; n: number }>();
    const byId = new Map((counts.results ?? []).map((r) => [r.promotion_id, r.n]));

    // 码统计：个数 / 可用个数 / 总容量（NULL 表示有不限量的码）
    const codeRows = await env.DB.prepare(
      `SELECT promotion_id,
              COUNT(*) AS codes,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
              SUM(CASE WHEN status = 'active' AND max_uses IS NULL THEN 1 ELSE 0 END) AS unlimited,
              SUM(CASE WHEN status = 'active' THEN COALESCE(max_uses, 0) ELSE 0 END) AS capacity
         FROM promotion_codes GROUP BY promotion_id`,
    ).all<{ promotion_id: number; codes: number; active: number; unlimited: number; capacity: number }>();
    const codesById = new Map(
      (codeRows.results ?? []).map((r) => [
        r.promotion_id,
        {
          codes: Number(r.codes),
          active: Number(r.active),
          capacity: Number(r.unlimited) > 0 ? null : Number(r.capacity),
        },
      ]),
    );

    // 邀请效果：已邀请 / 已首单 / 推荐礼包待领/已领
    const referralRows = await env.DB.prepare(
      `SELECT promotion_id,
              COUNT(*) AS bound,
              SUM(CASE WHEN rewarded_at IS NOT NULL THEN 1 ELSE 0 END) AS first_paid
         FROM referrals WHERE promotion_id IS NOT NULL GROUP BY promotion_id`,
    ).all<{ promotion_id: number; bound: number; first_paid: number }>();
    const giftRows = await env.DB.prepare(
      `SELECT f.promotion_id,
              SUM(CASE WHEN r.state IN ('pending', 'claiming') THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN r.state = 'claimed' THEN 1 ELSE 0 END) AS claimed
         FROM referral_rewards r JOIN referrals f ON f.id = r.referral_id
        WHERE r.role = 'referrer' AND f.promotion_id IS NOT NULL
        GROUP BY f.promotion_id`,
    ).all<{ promotion_id: number; pending: number; claimed: number }>();
    const giftsById = new Map(
      (giftRows.results ?? []).map((r) => [
        r.promotion_id,
        { pending: Number(r.pending), claimed: Number(r.claimed) },
      ]),
    );
    const referralById = new Map(
      (referralRows.results ?? []).map((r) => {
        const gifts = giftsById.get(r.promotion_id) ?? { pending: 0, claimed: 0 };
        return [
          r.promotion_id,
          {
            bound: Number(r.bound),
            first_paid: Number(r.first_paid),
            gifts_pending: gifts.pending,
            gifts_claimed: gifts.claimed,
          },
        ];
      }),
    );

    return json({
      promotions: (rows.results ?? []).map((row) =>
        view(
          row,
          byId.get(row.id) ?? 0,
          codesById.get(row.id) ?? { codes: 0, active: 0, capacity: 0 },
          referralById.get(row.id),
        ),
      ),
    });
  }

  // ── 新建（默认 draft；要上线再调 publish）──
  if (method === "POST" && path === "/promotions") {
    const result = validate(await readBody(request));
    if (!result.ok) return json({ error: "invalid_promotion", errors: result.errors }, 400);
    const id = await insertPromotion(env, result.value, "draft");
    await audit(env, actor, "promotion_created", String(id), {
      kind: result.value.kind,
      auto_apply: result.value.auto_apply,
      benefit: `${result.value.benefit_type}:${result.value.benefit_value}`,
    });
    const row = await env.DB.prepare(`SELECT ${PROMOTION_COLUMNS} FROM promotions WHERE id = ?`)
      .bind(id)
      .first<PromotionRow>();
    return json({ promotion: view(row as PromotionRow, 0) }, 201);
  }

  const one = path.match(/^\/promotions\/(\d+)$/);
  if (method === "PATCH" && one) {
    const id = Number(one[1]);
    const row = await env.DB.prepare(`SELECT ${PROMOTION_COLUMNS} FROM promotions WHERE id = ?`)
      .bind(id)
      .first<PromotionRow>();
    if (!row) return fail(404, "promotion_not_found");
    // 发布会把规则冻结：之后只能结束 / 延期 / 加名额 / 管理券码 / 复制为新草稿。
    if (row.status !== "draft") {
      return fail(
        409,
        "promotion_published",
        "已经发布了，规则不能改；要调整请复制为新草稿",
      );
    }
    const result = validate({ ...view(row), ...(await readBody(request)) });
    if (!result.ok) return json({ error: "invalid_promotion", errors: result.errors }, 400);
    // 兼容旧流程：草稿里已经生成过码（新流程不会发生），仍按码锁保护已发出的承诺
    const locked = await lockedFields(env, id, rowToPromotion(row), result.value);
    if (locked.length) {
      return fail(
        409,
        "promotion_locked",
        `这条草稿在旧流程里已经生成过码，不能再改：${locked.join("、")}。要改请复制为新草稿。`,
      );
    }
    await updatePromotion(env, id, result.value);
    await audit(env, actor, "promotion_updated", String(id), {
      kind: result.value.kind,
      auto_apply: result.value.auto_apply,
    });
    const saved = await env.DB.prepare(`SELECT ${PROMOTION_COLUMNS} FROM promotions WHERE id = ?`)
      .bind(id)
      .first<PromotionRow>();
    return json({ promotion: view(saved as PromotionRow) });
  }

  // ── 复制为新草稿：发布后改规则的唯一入口（不带码、不带核销）──
  const duplicate = path.match(/^\/promotions\/(\d+)\/duplicate$/);
  if (method === "POST" && duplicate) {
    const sourceId = Number(duplicate[1]);
    const row = await env.DB.prepare(`SELECT ${PROMOTION_COLUMNS} FROM promotions WHERE id = ?`)
      .bind(sourceId)
      .first<PromotionRow>();
    if (!row) return fail(404, "promotion_not_found");

    const source = rowToPromotion(row);
    const name = `${source.name} 副本`.slice(0, 60);
    const result = validate({ ...view(row), name });
    if (!result.ok) return json({ error: "invalid_promotion", errors: result.errors }, 400);

    const id = await insertPromotion(env, result.value, "draft");
    // 名单属于规则：定向活动把名单一起复制，省得重新点一遍
    if (result.value.audience === "specific") {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO promotion_targets (promotion_id, customer_id, created_at)
         SELECT ?, customer_id, ? FROM promotion_targets WHERE promotion_id = ?`,
      )
        .bind(id, new Date().toISOString(), sourceId)
        .run();
    }
    await audit(env, actor, "promotion_duplicated", String(id), { from: sourceId });

    const saved = await env.DB.prepare(`SELECT ${PROMOTION_COLUMNS} FROM promotions WHERE id = ?`)
      .bind(id)
      .first<PromotionRow>();
    return json({ promotion: view(saved as PromotionRow, 0) }, 201);
  }

  // ── 延期：发布后唯一允许"变长"的操作，只增不减 ──
  const extend = path.match(/^\/promotions\/(\d+)\/extend$/);
  if (method === "POST" && extend) {
    const id = Number(extend[1]);
    const row = await env.DB.prepare(`SELECT ${PROMOTION_COLUMNS} FROM promotions WHERE id = ?`)
      .bind(id)
      .first<PromotionRow>();
    if (!row) return fail(404, "promotion_not_found");
    if (row.status !== "active") return fail(409, "invalid_state", "只有已发布的活动才能延期");

    const body = await readBody(request);
    const endsAt = typeof body.ends_at === "string" ? body.ends_at : "";
    if (!endsAt || Number.isNaN(Date.parse(endsAt))) {
      return fail(400, "invalid_request", "ends_at 必须是合法时间");
    }
    if (!row.ends_at) {
      return fail(
        409,
        "invalid_state",
        "这条活动没有结束时间（长期有效），无法延期；要限定时间请复制为新草稿",
      );
    }
    if (Date.parse(endsAt) <= Date.parse(row.ends_at)) {
      return fail(400, "invalid_request", "延期只能往后改");
    }

    await env.DB.prepare(`UPDATE promotions SET ends_at = ?, updated_at = ? WHERE id = ?`)
      .bind(new Date(endsAt).toISOString(), new Date().toISOString(), id)
      .run();
    await audit(env, actor, "promotion_extended", String(id), { ends_at: endsAt });
    return json({ ok: true });
  }

  // ── 加名额：礼包的"只增不减"操作（券没有总名额）──
  const supply = path.match(/^\/promotions\/(\d+)\/supply$/);
  if (method === "POST" && supply) {
    const id = Number(supply[1]);
    const row = await env.DB.prepare(`SELECT ${PROMOTION_COLUMNS} FROM promotions WHERE id = ?`)
      .bind(id)
      .first<PromotionRow>();
    if (!row) return fail(404, "promotion_not_found");
    if (row.status !== "active") return fail(409, "invalid_state", "只有已发布的活动才能加名额");
    if (row.kind !== "gift") return fail(409, "invalid_state", "只有礼包有总名额");

    const body = await readBody(request);
    const next = Number(body.max_uses);
    if (!Number.isInteger(next) || next < 1) {
      return fail(400, "invalid_request", "max_uses 必须是 ≥1 的整数");
    }
    if (row.max_uses === null) {
      return fail(409, "invalid_state", "这条礼包名额不限，不需要再加");
    }
    if (next <= row.max_uses) {
      return fail(400, "invalid_request", "名额只能调大，不能调小（要收紧请结束活动）");
    }

    await env.DB.prepare(`UPDATE promotions SET max_uses = ?, updated_at = ? WHERE id = ?`)
      .bind(next, new Date().toISOString(), id)
      .run();
    await audit(env, actor, "promotion_supplied", String(id), { max_uses: next });
    return json({ ok: true });
  }

  // ── 上线 / 收工（状态机在这里，PATCH 不碰 status）──
  const publish = path.match(/^\/promotions\/(\d+)\/publish$/);
  if (method === "POST" && publish) {
    const id = Number(publish[1]);
    // 发布闸门：定向名单 + 礼包人群。名单是单独一步写入的，所以只能放在发布时。
    const promo = await env.DB.prepare(
      `SELECT kind, audience FROM promotions WHERE id = ? AND status = 'draft'`,
    )
      .bind(id)
      .first<{ kind: string; audience: string }>();
    if (promo?.kind === "gift" && promo.audience === "new") {
      return fail(
        409,
        "promotion_gift_audience_new",
        "礼包只加在已有订阅上：新客没有订阅，领不了。请改人群，或改用免费试用",
      );
    }
    if (promo?.kind === "referral") {
      // 同一时间只允许一个生效邀请活动：绑定按"当前生效规则"落库，
      // 多条生效会让"哪条在发奖励"不可解释。已建立的关系仍按原规则发。
      const other = await env.DB.prepare(
        `SELECT 1 AS x FROM promotions WHERE kind = 'referral' AND status = 'active' LIMIT 1`,
      ).first<{ x: number }>();
      if (other) {
        return fail(
          409,
          "promotion_referral_active",
          "已有生效的邀请活动；先结束它再发布新的。已建立的关系仍按原规则享受首单折扣和奖励",
        );
      }
    }
    if (promo?.audience === "specific") {
      const count = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM promotion_targets WHERE promotion_id = ?`,
      )
        .bind(id)
        .first<{ n: number }>();
      if (!Number(count?.n ?? 0)) {
        return fail(
          409,
          "promotion_targets_empty",
          "这条活动是「指定客户」，但名单是空的；先选客户再上线",
        );
      }
    }
    const res = await env.DB.prepare(
      `UPDATE promotions SET status = 'active', updated_at = ? WHERE id = ? AND status = 'draft'`,
    )
      .bind(new Date().toISOString(), id)
      .run();
    if (!res.meta.changes) return fail(409, "invalid_state", "只有草稿能上线");
    await audit(env, actor, "promotion_published", String(id), null);
    return json({ ok: true });
  }

  const end = path.match(/^\/promotions\/(\d+)\/end$/);
  if (method === "POST" && end) {
    const id = Number(end[1]);
    const res = await env.DB.prepare(
      `UPDATE promotions SET status = 'ended', updated_at = ? WHERE id = ? AND status = 'active'`,
    )
      .bind(new Date().toISOString(), id)
      .run();
    if (!res.meta.changes) return fail(409, "invalid_state", "只有进行中的活动能结束");
    await audit(env, actor, "promotion_ended", String(id), null);
    return json({ ok: true });
  }

  // ── 点名名单（`audience='specific'`）──
  const targets = path.match(/^\/promotions\/(\d+)\/targets$/);
  if (targets && (method === "GET" || method === "PUT")) {
    const id = Number(targets[1]);
    const exists = await env.DB.prepare(`SELECT 1 AS x FROM promotions WHERE id = ?`)
      .bind(id)
      .first<{ x: number }>();
    if (!exists) return fail(404, "promotion_not_found");

    if (method === "GET") {
      const rows = await env.DB.prepare(
        `SELECT c.id, c.email, c.display_name
           FROM promotion_targets t JOIN customers c ON c.id = t.customer_id
          WHERE t.promotion_id = ? ORDER BY c.id`,
      )
        .bind(id)
        .all<{ id: number; email: string; display_name: string | null }>();
      return json({ customers: rows.results ?? [] });
    }

    const ids = readIdList((await readBody(request)).customer_ids);
    if (ids === null) return fail(400, "invalid_request", "customer_ids 必须是整数数组");

    // 整体替换：先删后插，语义与"这份名单就是全部"一致
    await env.DB.prepare(`DELETE FROM promotion_targets WHERE promotion_id = ?`).bind(id).run();
    const now = new Date().toISOString();
    for (const customerId of ids) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO promotion_targets (promotion_id, customer_id, created_at)
         VALUES (?, ?, ?)`,
      )
        .bind(id, customerId, now)
        .run();
    }
    await audit(env, actor, "promotion_targets_set", String(id), { count: ids.length });
    return json({ ok: true, count: ids.length });
  }


  // ── 删除：只在「草稿 + 没有码 + 没有核销」时允许 ──
  //   其余情况只能"结束" —— 已经发出去的承诺不能凭空消失。
  const del = path.match(/^\/promotions\/(\d+)$/);
  if (method === "DELETE" && del) {
    const id = Number(del[1]);
    const row = await env.DB.prepare(`SELECT status FROM promotions WHERE id = ?`)
      .bind(id)
      .first<{ status: string }>();
    if (!row) return fail(404, "promotion_not_found");
    if (row.status !== "draft") return fail(409, "invalid_state", "只有草稿能删除；进行中/已结束请用「结束」");

    const used = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM promotion_codes WHERE promotion_id = ?) AS codes,
              (SELECT COUNT(*) FROM redemptions WHERE promotion_id = ?) AS redemptions`,
    )
      .bind(id, id)
      .first<{ codes: number; redemptions: number }>();
    if (Number(used?.redemptions ?? 0) > 0) {
      return fail(409, "invalid_state", "已经有核销记录，不能删除");
    }
    if (Number(used?.codes ?? 0) > 0) {
      return fail(409, "invalid_state", "已经生成过码。先把码全部作废，再删除");
    }

    // 名单是子表：活动删了，名单行不能留成孤儿（否则旧 id 的名单会挂在空活动上）
    await env.DB.prepare(`DELETE FROM promotion_targets WHERE promotion_id = ?`).bind(id).run();
    await env.DB.prepare(`DELETE FROM promotions WHERE id = ?`).bind(id).run();
    await audit(env, actor, "promotion_deleted", String(id), null);
    return json({ ok: true });
  }

  // ── 邀请效果：统计 + 最近邀请记录 ──
  const referrals = path.match(/^\/promotions\/(\d+)\/referrals$/);
  if (method === "GET" && referrals) {
    const id = Number(referrals[1]);
    const promo = await env.DB.prepare(`SELECT kind FROM promotions WHERE id = ?`)
      .bind(id)
      .first<{ kind: string }>();
    if (!promo || promo.kind !== "referral") return fail(404, "promotion_not_found");

    const stats = await env.DB.prepare(
      `SELECT
         COUNT(*) AS bound,
         SUM(CASE WHEN rewarded_at IS NOT NULL THEN 1 ELSE 0 END) AS first_paid
       FROM referrals WHERE promotion_id = ?`,
    )
      .bind(id)
      .first<{
        bound: number | null;
        first_paid: number | null;
      }>();
    const gifts = await env.DB.prepare(
      `SELECT
         SUM(CASE WHEN r.state IN ('pending', 'claiming') THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN r.state = 'claimed' THEN 1 ELSE 0 END) AS claimed
       FROM referral_rewards r JOIN referrals f ON f.id = r.referral_id
      WHERE f.promotion_id = ? AND r.role = 'referrer'`,
    )
      .bind(id)
      .first<{ pending: number | null; claimed: number | null }>();
    // 已领权益按**实际到账**算（不限量只收得下天数时，会比配置少）
    const claimedGifts = await env.DB.prepare(
      `SELECT r.granted_json FROM referral_rewards r JOIN referrals f ON f.id = r.referral_id
        WHERE f.promotion_id = ? AND r.role = 'referrer' AND r.state = 'claimed'`,
    )
      .bind(id)
      .all<{ granted_json: string | null }>();
    let giftDays = 0;
    let giftGb = 0;
    for (const row of claimedGifts.results ?? []) {
      try {
        const parsed = row.granted_json ? (JSON.parse(row.granted_json) as { days?: number; gb?: number }) : null;
        giftDays += Number(parsed?.days ?? 0);
        giftGb += Number(parsed?.gb ?? 0);
      } catch {
        // 旧数据坏 JSON 不应让效果页 500
      }
    }
    const used = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM redemptions WHERE promotion_id = ? AND settled_at IS NOT NULL`,
    )
      .bind(id)
      .first<{ n: number }>();

    const rows = await env.DB.prepare(
      `SELECT f.id, f.created_at, f.rewarded_at, f.reward_type, f.reward_value,
              rc.email AS referee_email, rr.email AS referrer_email,
              cw.state AS gift_state, cw.claimed_at,
              EXISTS(
                SELECT 1 FROM redemptions d
                 WHERE d.promotion_id = f.promotion_id
                   AND d.customer_id = f.customer_id
                   AND d.settled_at IS NOT NULL
              ) AS discount_used
         FROM referrals f
         JOIN customers rc ON rc.id = f.customer_id
         JOIN customers rr ON rr.id = f.referrer_id
         LEFT JOIN referral_rewards cw ON cw.referral_id = f.id AND cw.role = 'referrer'
        WHERE f.promotion_id = ?
        ORDER BY f.id DESC LIMIT 100`,
    )
      .bind(id)
      .all<{
        id: number;
        created_at: string;
        rewarded_at: string | null;
        reward_type: string | null;
        reward_value: number | null;
        referee_email: string;
        referrer_email: string;
        gift_state: string | null;
        claimed_at: string | null;
        discount_used: number;
      }>();

    return json({
      stats: {
        bound: Number(stats?.bound ?? 0),
        first_paid: Number(stats?.first_paid ?? 0),
        discount_used: Number(used?.n ?? 0),
        gifts_pending: Number(gifts?.pending ?? 0),
        gifts_claimed: Number(gifts?.claimed ?? 0),
        gift_days: giftDays,
        gift_gb: giftGb,
      },
      rows: (rows.results ?? []).map((r) => ({
        id: r.id,
        created_at: r.created_at,
        rewarded_at: r.rewarded_at,
        gift_type: r.reward_type,
        gift_value: r.reward_value,
        referee_email: r.referee_email,
        referrer_email: r.referrer_email,
        gift_state: r.gift_state,
        claimed_at: r.claimed_at,
        discount_used: r.discount_used === 1,
      })),
    });
  }

  // ── 批次码：生成 / 列表 / 作废（契约 §2.9.7）──
  const codes = path.match(/^\/promotions\/(\d+)\/codes$/);
  if (codes && (method === "GET" || method === "POST")) {
    const id = Number(codes[1]);
    const exists = await env.DB.prepare(
      `SELECT kind, auto_apply, status, visible FROM promotions WHERE id = ?`,
    )
      .bind(id)
      .first<{ kind: string; auto_apply: number; status: string; visible: number }>();
    if (!exists) return fail(404, "promotion_not_found");

    if (method === "GET") {
      return json({ codes: await listCodes(env, id) });
    }

    // 自动生效与发码互斥（契约 §2.9.3，v19）：门已经对所有人开了，再发码不增加
    // 任何折扣，只会白白吃掉码的名额，还让“渠道带来 N 单”的报表失真。
    if (exists.auto_apply === 1) {
      return fail(
        409,
        "promotion_auto_apply",
        "这个活动是自动生效的，不需要发码；要给渠道发码请另建一个凭码活动",
      );
    }

    // 礼包只有两类：无码（上架）和有码（不上架）。无码礼包不能发码。
    if (exists.kind === "gift" && exists.visible === 1) {
      return fail(
        409,
        "promotion_no_code_gift",
        "无码礼包不能发码；要发码请复制为有码礼包",
      );
    }

    // 码是发布后的分发手段：草稿期还没有对外承诺，也避免"码先于活动"。
    if (exists.status !== "active") {
      return fail(
        409,
        "promotion_not_published",
        exists.status === "ended" ? "活动已结束，不能再生成码" : "发布后才能生成码",
      );
    }

    const body = await readBody(request);
    const count = Number(body.count ?? 0);
    if (!Number.isInteger(count) || count < 1 || count > 500) {
      return fail(400, "invalid_request", "count 必须是 1–500 的整数");
    }
    // 码上的用量是**分发控制**，不是定价：用户输码之后才看到价，所以它不影响
    // "卡片价 = 实付"。`max_uses` 传 null = 不限（共享码）。
    const maxUses = body.max_uses === undefined ? 1 : Number(body.max_uses);
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
      return fail(400, "invalid_request", "max_uses 必须是 ≥1 的整数（null = 不限）");
    }
    const prefix = typeof body.prefix === "string" ? body.prefix : null;

    const { batchId, codes: created } = await generateCodes(env, {
      promotionId: id,
      count,
      maxUses,
      prefix,
      expiresAt: typeof body.expires_at === "string" && body.expires_at ? body.expires_at : null,
      note: typeof body.note === "string" && body.note ? body.note : null,
    });
    await audit(env, actor, "promotion_codes_generated", String(id), {
      batch_id: batchId,
      requested: count,
      created: created.length,
    });
    // 数量不够就如实返回（撞码重试有上限，不假装成功）
    return json({ batch_id: batchId, codes: created, requested: count }, 201);
  }

  // ── 整批作废：码泄露 / 渠道停投时的止损（只作废这个批次里还 active 的码）──
  const revokeBatch = path.match(/^\/promotions\/(\d+)\/codes\/revoke$/);
  if (method === "POST" && revokeBatch) {
    const promotionId = Number(revokeBatch[1]);
    const exists = await env.DB.prepare(`SELECT 1 AS x FROM promotions WHERE id = ?`)
      .bind(promotionId)
      .first<{ x: number }>();
    if (!exists) return fail(404, "promotion_not_found");

    const body = await readBody(request);
    const batchId = typeof body.batch_id === "string" ? body.batch_id.trim() : "";
    if (!batchId) return fail(400, "invalid_request", "batch_id 必填");

    const res = await env.DB.prepare(
      `UPDATE promotion_codes SET status = 'revoked'
        WHERE promotion_id = ? AND batch_id = ? AND status = 'active'`,
    )
      .bind(promotionId, batchId)
      .run();
    const revoked = Number(res.meta.changes ?? 0);
    if (!revoked) return fail(404, "code_batch_not_found", "这个批次没有可作废的码");

    await audit(env, actor, "promotion_codes_revoked_batch", String(promotionId), {
      batch_id: batchId,
      revoked,
    });
    return json({ ok: true, revoked });
  }

  const oneCode = path.match(/^\/promotions\/(\d+)\/codes\/(\d+)$/);
  if (method === "DELETE" && oneCode) {
    const [promotionId, codeId] = [Number(oneCode[1]), Number(oneCode[2])];
    const ok = await revokeCode(env, promotionId, codeId);
    if (!ok) return fail(404, "code_not_found", "这个码不存在或已经作废");
    await audit(env, actor, "promotion_code_revoked", String(promotionId), { code_id: codeId });
    return json({ ok: true });
  }

  return null;
}

/** 把 `[1,2,3]` 归一成去重后的正整数数组；含非法值返回 null（整体拒绝） */
function readIdList(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const out = new Set<number>();
  for (const v of raw) {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isInteger(n) || n <= 0) return null;
    out.add(n);
  }
  return [...out];
}
