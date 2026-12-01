/**
 * 营销 · 优惠券 / 礼包 / 邀请返利 —— 列表页
 *
 * 三种物件共用一张列表，但列按类型定制。新建 / 编辑在独立页面
 * （`/marketing/coupons|gifts|referrals/new`、`/:id/edit`），列表只负责浏览与状态机。
 */
import { useCallback, useEffect, useState } from "react";

import { api, ApiError, type PromotionKind, type PromotionView } from "../api";
import { navigate, promotionDetailPath, promotionEditPath, promotionNewPath } from "../nav";
import { primaryActionLabel, shelfBadge } from "./promotion/entry";
import { referralRewardText } from "./promotion/promotion-form";
import { AUDIENCE_OPTIONS, PROMOTION_INTROS, PROMOTION_STATUS, PROMOTION_TITLES } from "./promotion/constants";
import { benefitText } from "./promotion/promotion-form";

const message = (err: unknown, fallback: string) =>
  err instanceof ApiError && err.message && err.message !== err.code ? err.message : fallback;

const PLAN_KINDS: { value: string; label: string }[] = [
  { value: "period", label: "周期套餐" },
  { value: "traffic", label: "流量套餐" },
  { value: "addon", label: "加购包" },
];

const yuan = (minor: number): string => (minor / 100).toFixed(2);

/** 与表单摘要、结账文案同一套口径（`promotion-form.ts`）。 */
function benefitLabel(p: Pick<PromotionView, "benefit_type" | "benefit_value">): string {
  return benefitText(p);
}

/** 礼包的内容：送多少天 / 多少 GB（两个维度独立，谁也没连带） */
function rewardsLabel(r: { days: number; gb: number }): string {
  const parts: string[] = [];
  if (r.days > 0) parts.push(`+${r.days} 天`);
  if (r.gb > 0) parts.push(`+${r.gb} GB`);
  return parts.length ? parts.join(" · ") : "空礼包";
}

function referralRewardLabel(p: PromotionView): string {
  return `首单券 ${benefitLabel(p)} · 邀请人礼包 ${referralRewardText(
    p.referrer_reward_type,
    p.referrer_reward_value,
  )}`;
}

function audienceLabel(p: PromotionView): string {
  if (p.kind === "referral") return "新客（首单前）";
  const label = AUDIENCE_OPTIONS.find((a) => a.value === p.audience)?.label ?? "所有人";
  const parts = [p.audience === "expiring" ? `${label}（${p.audience_days ?? 7} 天内）` : label];
  if (p.new_user_within_days !== null) parts.push(`注册 ${p.new_user_within_days} 天内`);
  return parts.join(" · ");
}

function scopeLabel(p: PromotionView): string {
  if (p.kind === "referral") return "—";
  const parts: string[] = [];
  if (p.limit_plan_kinds.length) {
    parts.push(
      p.limit_plan_kinds
        .map((k) => PLAN_KINDS.find((x) => x.value === k)?.label ?? k)
        .join("/"),
    );
  }
  if (p.limit_plan_ids.length) parts.push(`${p.limit_plan_ids.length} 个指定套餐`);
  if (p.min_subtotal_minor > 0) parts.push(`满 ¥${yuan(p.min_subtotal_minor)}`);
  return parts.length ? parts.join(" · ") : "全部套餐";
}

function windowLabel(p: PromotionView): string {
  if (p.kind === "referral") return "发布/结束控制";
  if (!p.starts_at && !p.ends_at) return "长期";
  const d = (iso: string | null) => (iso ? iso.slice(0, 10) : null);
  const start = d(p.starts_at);
  const end = d(p.ends_at);
  if (start && end) return `${start} → ${end}`;
  if (start) return `${start} 起`;
  if (end) return `至 ${end}`;
  return "长期";
}

/** 怎么送出去：从 auto_apply / 码统计 / 人群 推导，不让用户猜 */
function deliveryLabel(p: PromotionView): string {
  const ways: string[] = [];
  if (p.kind === "gift") {
    ways.push(
      p.visible ? (p.audience === "specific" ? "定向货架" : "货架可见") : "只发码",
    );
    const stats = p.code_stats;
    if (stats && stats.codes > 0) ways.push(`${stats.codes} 个码`);
    return ways.join(" / ");
  }
  if (p.kind === "referral") return "注册时填邀请码";
  if (p.auto_apply) {
    // 定向券只对名单里的用户展示 —— 不是"公开站内展示"
    ways.push(p.audience === "specific" ? "定向展示" : p.visible ? "站内展示" : "站内自动抵扣");
  } else {
    const stats = p.code_stats;
    // 共享码 / 一人一码只是"码数 × 每码次数"的口语说法，列表只报事实
    ways.push(stats && stats.codes > 0 ? `凭码 · ${stats.codes} 个码` : "凭码 · 未发码");
  }
  return ways.join(" / ");
}

/** 展示层的时间状态：存储状态只有草稿/已发布/已结束，时间窗另行表达 */
function timeBadge(p: PromotionView): { label: string; color: string } | null {
  if (p.status !== "active") return null;
  const now = Date.now();
  if (p.starts_at && Date.parse(p.starts_at) > now) return { label: "待生效", color: "gold" };
  if (p.ends_at && Date.parse(p.ends_at) <= now) return { label: "已过期", color: "default" };
  return { label: "进行中", color: "green" };
}

export default function PromotionsList({ kind }: { kind: PromotionKind }) {
  const [items, setItems] = useState<PromotionView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isGift = kind === "gift";
  const isReferral = kind === "referral";

  const reload = useCallback(async () => {
    try {
      const r = await api.promotions();
      setItems(r.promotions.filter((p) => p.kind === kind));
      setError(null);
    } catch (e) {
      setError(message(e, "加载失败"));
    }
  }, [kind]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function run(action: () => Promise<unknown>, okMessage: string): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(okMessage);
      await reload();
    } catch (e) {
      setError(message(e, "操作失败"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="card">
        <div className="row between">
          <div>
            <h3>{PROMOTION_TITLES[kind]}</h3>
            <p className="hint">{PROMOTION_INTROS[kind]}</p>
          </div>
          <button
            className="primary"
            disabled={busy}
            onClick={() => navigate(promotionNewPath(kind))}
          >
            新建{PROMOTION_TITLES[kind]}
          </button>
        </div>

        {error && (
          <div className="notice error">
            {error}
            <button className="link" onClick={() => void reload()}>
              重试
            </button>
          </div>
        )}
        {notice && <div className="notice ok">{notice}</div>}

        {items.length === 0 ? (
          <div className="empty">
            <span className="ico">◈</span>还没有活动。先建一个草稿，确认规则后点「发布」。
            <div style={{ marginTop: 8 }}>
              <button className="link" onClick={() => navigate(promotionNewPath(kind))}>
                新建{PROMOTION_TITLES[kind]}
              </button>
            </div>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>名称</th>
                  <th>怎么送</th>
                  <th>{isGift ? "送什么" : isReferral ? "奖励" : "力度"}</th>
                  <th>{isReferral ? "被邀请人" : "人群"}</th>
                  <th>范围</th>
                  <th>{isReferral ? "邀请效果" : "使用/领取 / 名额"}</th>
                  <th>{isReferral ? "生命周期" : "有效期"}</th>
                  <th>状态</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((p) => {
                  const status = PROMOTION_STATUS[p.status] ?? {
                    label: p.status,
                    tone: "tag-dim",
                  };
                  // 凭码券 / 有码礼包，日常动作是管码；无码 / 自动券 / 邀请是查看
                  const action = primaryActionLabel(p);
                  const manageCodes = action === "管理码";
                  return (
                    <tr key={p.id}>
                      <td className="wrap">
                        <button
                          type="button"
                          className="link"
                          style={{ textAlign: "left" }}
                          onClick={() => navigate(promotionDetailPath(kind, p.id))}
                        >
                          <strong>{p.name}</strong>
                        </button>
                        {(() => {
                          const badge = shelfBadge(p);
                          return badge ? <div className="mono">角标：{badge}</div> : null;
                        })()}
                      </td>
                      <td>{deliveryLabel(p)}</td>
                      <td>
                        {isGift
                          ? rewardsLabel(p.rewards)
                          : isReferral
                            ? referralRewardLabel(p)
                            : benefitLabel(p)}
                      </td>
                      <td>{audienceLabel(p)}</td>
                      <td>{scopeLabel(p)}</td>
                      <td>
                        {isReferral ? (
                          <>
                            {p.referral_stats?.bound ?? 0} 邀请 / {p.referral_stats?.first_paid ?? 0} 首单
                            <div className="mono">
                              礼包 待领 {p.referral_stats?.gifts_pending ?? 0} · 已领{" "}
                              {p.referral_stats?.gifts_claimed ?? 0}
                            </div>
                          </>
                        ) : p.kind === "coupon" && p.auto_apply ? (
                          <>
                            {p.uses ?? 0} 次
                            <div className="mono">自动展示</div>
                          </>
                        ) : (
                          <>
                            {p.uses ?? 0} /{" "}
                            {p.kind === "gift"
                              ? (p.max_uses ?? "不限")
                              : (p.code_stats?.capacity ?? "不限")}
                            <div className="mono">
                              {p.kind === "gift"
                                ? p.visible
                                  ? "纯货架"
                                  : p.code_stats && p.code_stats.codes > 0
                                    ? `${p.code_stats.codes} 个码`
                                    : "未发码"
                                : p.code_stats && p.code_stats.codes > 0
                                  ? `${p.code_stats.codes} 个码`
                                  : "未发码"}
                            </div>
                          </>
                        )}
                      </td>
                      <td>{windowLabel(p)}</td>
                      <td>
                        <span className={`tag ${status.tone}`}>{status.label}</span>
                        {(() => {
                          const time = timeBadge(p);
                          return time ? (
                            <div className="mono" style={{ marginTop: 2 }}>
                              {time.label}
                            </div>
                          ) : null;
                        })()}
                      </td>
                      <td className="actions">
                        <button
                          className={manageCodes ? "primary" : undefined}
                          disabled={busy}
                          onClick={() => navigate(promotionDetailPath(kind, p.id))}
                        >
                          {action}
                        </button>
                        {p.status === "draft" && (
                          <>
                            <button disabled={busy} onClick={() => navigate(promotionEditPath(kind, p.id))}>
                              编辑
                            </button>
                            <button
                              className="primary"
                              disabled={busy}
                              onClick={() => void run(() => api.publishPromotion(p.id), "已发布")}
                            >
                              发布
                            </button>
                          </>
                        )}
                        {p.status === "active" && (
                          <button
                            className="danger"
                            disabled={busy}
                            onClick={() => void run(() => api.endPromotion(p.id), "已结束")}
                          >
                            结束
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <p className="hint" style={{ marginTop: 12 }}>
          {isGift
            ? "礼包两类：无码上货架（用户自己领）、有码凭码兑换（不上架）。都只改权益、不产生订单；凭证是结算后的记录（含活动快照）。"
            : isReferral
              ? "邀请：被邀请人首单自动抵扣（首单券）；首单支付成功后邀请人拿推荐礼包。邀请码是每个客户自己的，不是活动码；同一时间只有一个生效邀请活动。"
              : "规则：一次下单最多生效一个折扣（多个命中取更优，不叠加）；使用/领取在支付成功后才记录。"}
        </p>
      </div>
    </div>
  );
}
