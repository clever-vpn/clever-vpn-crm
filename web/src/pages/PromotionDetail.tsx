/**
 * 优惠券 / 礼包 / 邀请的详情页。
 *
 * 发布即冻结：这一页的「规则」是只读的；改规则只能复制为新草稿。
 * 线上只保留两种动作：结束（立即）与"只增不减"的运营（延期 / 礼包加名额）。
 * 码是另一块业务，在「券码」tab 里生成与管理。
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import { Alert, Button, Modal, Skeleton, Tabs, Tag, Tooltip, Typography, message } from "antd";
import { ArrowLeftOutlined, CopyOutlined, EditOutlined } from "@ant-design/icons";

import { api, ApiError, type PromotionView } from "../api";
import {
  navigate,
  promotionDetailPath,
  promotionEditPath,
  promotionListPath,
} from "../nav";
import { PROMOTION_STATUS } from "./promotion/constants";
import { canHaveCodes, defaultDetailTab, isCodePrimary, shelfBadge } from "./promotion/entry";
import PromotionReferrals from "./promotion/PromotionReferrals";
import {
  PLAN_KIND_LABELS,
  audienceText,
  benefitText,
  planScopeOf,
  referralRewardText,
  windowText,
} from "./promotion/promotion-form";
import PromotionCodes from "./promotion/PromotionCodes";

import type { PromotionKind, PromotionStatus } from "../promotion-types";
import type { TargetCustomer } from "./promotion/promotion-form";

const KIND_LABEL: Record<PromotionKind, string> = {
  coupon: "优惠券",
  gift: "礼包",
  referral: "邀请",
};

function errText(e: unknown): string {
  if (e instanceof ApiError) return e.message || e.code;
  return e instanceof Error ? e.message : String(e);
}

const toLocalInput = (iso: string | null): string => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** 展示层的时间状态：存储状态只有 draft/active/ended，时间窗另行表达 */
function timeBadge(p: PromotionView): { label: string; color: string } | null {
  if (p.status !== "active") return null;
  const now = Date.now();
  if (p.starts_at && Date.parse(p.starts_at) > now) return { label: "待生效", color: "gold" };
  if (p.ends_at && Date.parse(p.ends_at) <= now) return { label: "已过期", color: "default" };
  return { label: "进行中", color: "green" };
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div style={{ fontSize: 12, color: "var(--text-dim)" }}>{label}</div>
      <div style={{ marginTop: 2 }}>{value}</div>
    </div>
  );
}

function scopeText(p: PromotionView): string {
  const scope = planScopeOf(p);
  const parts: string[] = [];
  if (scope.mode === "kinds") parts.push(scope.kinds.map((k) => PLAN_KIND_LABELS[k]).join(" / "));
  if (scope.mode === "plans") parts.push(`${scope.ids.length} 个指定套餐`);
  if (p.min_subtotal_minor > 0) parts.push(`满 ¥${(p.min_subtotal_minor / 100).toFixed(2)}`);
  return parts.length ? parts.join(" · ") : "全部套餐";
}

function deliveryText(p: PromotionView): string {
  if (p.kind === "coupon") return p.auto_apply ? "自动展示" : "凭码使用";
  if (p.kind === "gift") {
    if (!p.visible) return "凭码兑换（不上货架）";
    return `货架领取（${p.audience === "specific" ? "定向" : "公开"}）`;
  }
  return "注册时填邀请码";
}

export default function PromotionDetail({ kind, id }: { kind: PromotionKind; id: number }) {
  const [promotion, setPromotion] = useState<PromotionView | null>(null);
  const [targets, setTargets] = useState<TargetCustomer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 当前页签；null = 用默认页签（发布后的码活动默认进「券码」） */
  const [tab, setTab] = useState<string | null>(null);

  const [extendOpen, setExtendOpen] = useState(false);
  const [extendValue, setExtendValue] = useState("");
  const [supplyOpen, setSupplyOpen] = useState(false);
  const [supplyValue, setSupplyValue] = useState(1);

  const listPath = promotionListPath(kind);
  const status: PromotionStatus = promotion?.status ?? "draft";
  const stored = PROMOTION_STATUS[status];
  const time = promotion ? timeBadge(promotion) : null;

  const reload = useCallback(async () => {
    try {
      const { promotions } = await api.promotions();
      const target = promotions.find((p) => p.id === id && p.kind === kind);
      if (!target) {
        setError("活动不存在或已删除");
      } else {
        setPromotion(target);
        setError(null);
        if (target.audience === "specific") {
          try {
            const result = await api.promotionTargets(target.id);
            setTargets(result.customers);
          } catch {
            /* 名单读不到不阻塞详情 */
          }
        }
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [id, kind]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // 切换活动时回到默认页签（发布后的码活动默认「券码」）
  useEffect(() => {
    setTab(null);
  }, [id]);

  async function run(action: () => Promise<unknown>, ok: string): Promise<boolean> {
    setBusy(true);
    try {
      await action();
      message.success(ok);
      await reload();
      return true;
    } catch (e) {
      message.error(errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function duplicate(): Promise<void> {
    setBusy(true);
    try {
      const created = await api.duplicatePromotion(id);
      message.success("已复制为新草稿");
      navigate(promotionEditPath(kind, created.promotion.id));
    } catch (e) {
      message.error(errText(e));
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="card">
        <Skeleton active paragraph={{ rows: 6 }} />
      </div>
    );
  }

  if (error || !promotion) {
    return (
      <div className="stack">
        <Alert type="error" showIcon message={error ?? "活动不存在或已删除"} />
        <div>
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(listPath)}>
            返回列表
          </Button>
        </div>
      </div>
    );
  }

  const canExtend = promotion.status === "active" && promotion.ends_at !== null;
  const canSupply =
    promotion.status === "active" && promotion.kind === "gift" && promotion.max_uses !== null;
  const codePrimary = isCodePrimary(promotion);
  const codes = canHaveCodes(promotion);
  const isReferral = promotion.kind === "referral";

  const referralRule = (
    <div className="card">
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: 18,
        }}
      >
        <Info label="类型" value={KIND_LABEL[promotion.kind]} />
        <Info label="名称（用户可见）" value={promotion.name} />
        <Info
          label="状态"
          value={
            <span className="row" style={{ gap: 6 }}>
              <Tag color={status === "active" ? "green" : status === "ended" ? "default" : "gold"}>
                {stored?.label ?? status}
              </Tag>
              {time && <Tag color={time.color}>{time.label}</Tag>}
            </span>
          }
        />
        <Info label="角标" value={promotion.badge_label_full ?? promotion.badge_label ?? "—"} />
        <Info label="被邀请人首单优惠券" value={benefitText(promotion)} />
        <Info
          label="邀请人礼包"
          value={referralRewardText(promotion.referrer_reward_type, promotion.referrer_reward_value)}
        />
        <Info
          label="邀请码"
          value="每个客户在 App「我的 → 邀请好友」里看到自己的邀请码；注册时选填"
        />
        <Info
          label="触发"
          value="被邀请人首单自动参与最优优惠（和普通券取最优）；首单支付成功后，邀请人拿一份推荐礼包，在「我的礼包」里自己领"
        />
        <Info label="生效方式" value="同一时间只有一个生效邀请活动；发布后规则冻结" />
      </div>
    </div>
  );

  const ruleTab = (
    <div className="card">
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: 18,
        }}
      >
        <Info label="类型" value={KIND_LABEL[promotion.kind]} />
        <Info
          label={
            promotion.kind === "coupon"
              ? "名称（后台可见）"
              : promotion.kind === "gift"
                ? "名称（用户可见）"
                : "名称"
          }
          value={promotion.name}
        />
        <Info
          label="状态"
          value={
            <span className="row" style={{ gap: 6 }}>
              <Tag color={status === "active" ? "green" : status === "ended" ? "default" : "gold"}>
                {stored?.label ?? status}
              </Tag>
              {time && <Tag color={time.color}>{time.label}</Tag>}
            </span>
          }
        />
        <Info label="人群" value={audienceText(promotion, targets.length)} />
        <Info
          label={promotion.kind === "gift" ? "适用订阅" : "适用范围"}
          value={scopeText(promotion)}
        />
        <Info label="用户怎么拿到" value={deliveryText(promotion)} />
        <Info label="有效期" value={windowText(promotion)} />

        {promotion.kind === "coupon" && (
          <>
            <Info label="减免方式 / 力度" value={benefitText(promotion)} />
            <Info
              label="角标"
              value={
                promotion.auto_apply ? (
                  promotion.badge_label_full ?? "—"
                ) : (
                  <span className="hint">凭码券不进定价页</span>
                )
              }
            />
          </>
        )}

        {promotion.kind === "gift" && (
          <>
            <Info
              label="送什么"
              value={
                [
                  promotion.rewards.days > 0 ? `+${promotion.rewards.days} 天` : null,
                  promotion.rewards.gb > 0 ? `+${promotion.rewards.gb} GB` : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "空礼包"
              }
            />
            <Info
              label="领取情况"
              value={`${promotion.uses ?? 0} / ${promotion.max_uses === null ? "不限" : `${promotion.max_uses} 份`}`}
            />
            <Info label="总名额" value={promotion.max_uses === null ? "不限" : `${promotion.max_uses} 份`} />
            <Info label="角标" value={shelfBadge(promotion) || "—"} />
            <Info label="收据邮件" value={promotion.notify ? "发送" : "不发"} />
          </>
        )}

        {promotion.audience === "specific" && (
          <Info
            label="客户名单"
            value={
              targets.length
                ? `${targets.length} 位：${targets.slice(0, 3).map((c) => c.email).join("、")}${targets.length > 3 ? " …" : ""}`
                : "还没有客户"
            }
          />
        )}

        {codes && (
          <Info
            label="券码"
            value={`${promotion.code_stats?.codes ?? 0} 个（可用 ${promotion.code_stats?.active ?? 0}）`}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="stack">
      <div className="card">
        <div className="row between" style={{ flexWrap: "wrap", gap: 10 }}>
          <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
            <Tooltip title="返回列表">
              <Button type="text" icon={<ArrowLeftOutlined />} aria-label="返回列表" onClick={() => navigate(listPath)} />
            </Tooltip>
            <Typography.Title level={5} style={{ margin: 0 }}>
              {promotion.name}
            </Typography.Title>
            <Tag color={status === "active" ? "green" : status === "ended" ? "default" : "gold"}>
              {stored?.label ?? status}
            </Tag>
            {time && <Tag color={time.color}>{time.label}</Tag>}
          </div>

          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {status === "draft" && (
              <>
                <Button icon={<EditOutlined />} onClick={() => navigate(promotionEditPath(kind, id))}>
                  编辑
                </Button>
                <Button
                  type="primary"
                  loading={busy}
                  onClick={() => {
                    Modal.confirm({
                      title: "发布这条活动？",
                      content:
                        promotion.kind === "referral"
                          ? "发布后，新注册用户填邀请码即绑定；被邀请人首单自动抵扣；首单支付成功后邀请人拿推荐礼包。规则冻结。"
                          : promotion.kind === "coupon" && promotion.auto_apply
                            ? "发布后定价页立即显示折后价；规则冻结，不能再修改。"
                            : promotion.kind === "gift"
                              ? promotion.visible
                                ? `发布后出现在${promotion.audience === "specific" ? "名单用户的" : "符合条件用户的"}「我的礼包」里；规则冻结，不能再修改。`
                                : "发布后不上货架；在券码页发码后用户凭码兑换；规则冻结，不能再修改。"
                              : "发布后规则冻结，不能再修改。",
                      okText: "发布",
                      cancelText: "取消",
                      onOk: async () => {
                        const ok = await run(() => api.publishPromotion(id), "已发布");
                        // 发布后默认页签可能从规则变券码；回到"未手动选择"状态
                        if (ok) setTab(null);
                      },
                    });
                  }}
                >
                  发布
                </Button>
              </>
            )}

            {status === "active" && (
              <Button
                danger
                loading={busy}
                onClick={() => {
                  Modal.confirm({
                    title: "结束这条活动？",
                    content: "结束后立刻停止新的使用；已经使用/领取的记录保留。",
                    okText: "结束",
                    okButtonProps: { danger: true },
                    cancelText: "取消",
                    onOk: () => run(() => api.endPromotion(id), "已结束"),
                  });
                }}
              >
                结束
              </Button>
            )}

            {canExtend && (
              <Button
                onClick={() => {
                  setExtendValue(toLocalInput(promotion.ends_at));
                  setExtendOpen(true);
                }}
              >
                延期
              </Button>
            )}

            {canSupply && (
              <Button
                onClick={() => {
                  setSupplyValue(promotion.max_uses ?? 1);
                  setSupplyOpen(true);
                }}
              >
                加名额
              </Button>
            )}

            <Button icon={<CopyOutlined />} loading={busy} onClick={() => void duplicate()}>
              复制为新草稿
            </Button>
          </div>
        </div>

        {promotion.status === "draft" && (
          <p className="hint" style={{ margin: "10px 0 0" }}>
            发布后规则冻结；要调整请复制为新草稿。
          </p>
        )}
      </div>

      {isReferral ? (
        promotion.status === "draft" ? (
          referralRule
        ) : (
          <Tabs
            activeKey={tab ?? "referrals"}
            onChange={setTab}
            items={[
              {
                key: "referrals",
                label: "邀请效果",
                children: <PromotionReferrals promotionId={promotion.id} />,
              },
              { key: "rule", label: "规则（只读）", children: referralRule },
            ]}
          />
        )
      ) : codes ? (
        <Tabs
          activeKey={tab ?? defaultDetailTab(promotion)}
          onChange={setTab}
          items={
            codePrimary
              ? [
                  {
                    key: "codes",
                    label: "券码",
                    children: <PromotionCodes promotion={promotion} onChanged={() => void reload()} />,
                  },
                  { key: "rule", label: "规则（只读）", children: ruleTab },
                ]
              : [
                  { key: "rule", label: "规则（只读）", children: ruleTab },
                  {
                    key: "codes",
                    label: "券码",
                    children: <PromotionCodes promotion={promotion} onChanged={() => void reload()} />,
                  },
                ]
          }
        />
      ) : (
        ruleTab
      )}

      <Modal
        open={extendOpen}
        title="延期"
        okText="延期"
        cancelText="取消"
        confirmLoading={busy}
        onCancel={() => setExtendOpen(false)}
        onOk={async () => {
          if (!extendValue) {
            message.error("请选择新的结束时间");
            return;
          }
          const ok = await run(
            () => api.extendPromotion(id, new Date(extendValue).toISOString()),
            "已延期",
          );
          if (ok) setExtendOpen(false);
        }}
      >
        <p className="hint">延期只往后改；已经发出去的码会一起延长。</p>
        <input
          type="datetime-local"
          value={extendValue}
          onChange={(e) => setExtendValue(e.target.value)}
          style={{ width: "100%" }}
        />
      </Modal>

      <Modal
        open={supplyOpen}
        title="加名额"
        okText="保存"
        cancelText="取消"
        confirmLoading={busy}
        onCancel={() => setSupplyOpen(false)}
        onOk={async () => {
          if (!(supplyValue > (promotion.max_uses ?? 0))) {
            message.error("名额只能调大");
            return;
          }
          const ok = await run(() => api.supplyPromotion(id, supplyValue), "已加名额");
          if (ok) setSupplyOpen(false);
        }}
      >
        <p className="hint">名额只能调大；要收紧请结束活动。</p>
        <input
          type="number"
          min={(promotion.max_uses ?? 0) + 1}
          value={supplyValue}
          onChange={(e) => setSupplyValue(Number(e.target.value) || 0)}
          style={{ width: "100%" }}
        />
      </Modal>
    </div>
  );
}
