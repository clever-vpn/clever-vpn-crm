/**
 * 促销活动表单内容区（优惠券 / 礼包 / 邀请返利）
 *
 * 只做**规则**。码不在这里：规则只回答"自动展示还是凭码使用"，
 * 批次形状与发放在发布后的「券码」页（`PromotionCodes`）。
 *
 * 三条设计原则：
 *
 * 1. **概念少、分组少**。优惠券只有四组：优惠内容 / 谁能用 / 用户怎么拿到 / 有效期；
 *    名称、开始时间、注册时间这些低频项收进「更多设置」。
 * 2. **解释进 `?`**。页面上不写说明书；计算出来的短句（"用户少付 ¥3.00"）直接显示。
 * 3. **能推导的不让人填**。名称与角标可留空，保存时由纯函数派生。
 */
import { useMemo, useState } from "react";

import { Button, Checkbox, Collapse, Radio, Select, Tag, Tooltip } from "antd";
import { QuestionCircleOutlined } from "@ant-design/icons";

import { AUDIENCE_OPTIONS } from "./constants";
import {
  PLAN_KINDS,
  PLAN_KIND_LABELS,
  PLAN_SCOPE_OPTIONS,
  RULE_DELIVERY_OPTIONS,
  audienceOptionsFor,
  badgePreview,
  benefitText,
  derivedName,
  ruleDeliveryOf,
} from "./promotion-form";
import TargetPickerModal from "./TargetPickerModal";

import type { PlanView } from "../../plan-types";
import type { PromotionDraft, PromotionKind } from "../../promotion-types";
import type { PlanScopeMode, PromotionFieldErrors, TargetCustomer } from "./promotion-form";

const GIFT_DELIVERY_OPTIONS = [
  { value: "shelf", label: "无码 · 上货架", desc: "够格的人在「我的礼包」里自己领；没有券码。" },
  { value: "code", label: "有码 · 凭码兑换", desc: "不上货架；发布后在券码页发码，用户凭码兑换。" },
] as const;

const toIso = (local: string): string | null => (local ? new Date(local).toISOString() : null);
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const yuan = (minor: number): string => (minor / 100).toFixed(2);
const toMinor = (text: string): number => Math.round((Number.parseFloat(text) || 0) * 100);

/** 解释性文案统一收进 `?`，hover / 点击才展开 */
function Tip({ children }: { children: React.ReactNode }) {
  return (
    <Tooltip title={children}>
      <QuestionCircleOutlined
        aria-label="说明"
        style={{ color: "var(--text-weak)", cursor: "help", fontSize: 12 }}
      />
    </Tooltip>
  );
}

function Field({
  label,
  tip,
  error,
  as = "label",
  locked,
  children,
}: {
  label: string;
  tip?: React.ReactNode;
  error?: string;
  /** 多个控件（如 Checkbox.Group）用 div，避免点标签误触第一个控件 */
  as?: "label" | "div";
  /** 兼容旧流程：草稿里已有码时降不透明度（原因在顶部统一说一次） */
  locked?: boolean;
  children: React.ReactNode;
}) {
  const Wrapper = as;
  return (
    <Wrapper className="field" style={{ marginBottom: 0, opacity: locked ? 0.75 : 1 }}>
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          fontSize: 12,
          color: "var(--text-dim)",
        }}
      >
        {label}
        {tip && <Tip>{tip}</Tip>}
      </span>
      {children}
      {error ? (
        <small className="form-error" role="alert">
          {error}
        </small>
      ) : null}
    </Wrapper>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card">
      <div className="card-head" style={{ marginBottom: 12 }}>
        <div className="left">
          <h3 style={{ margin: 0 }}>{title}</h3>
        </div>
      </div>
      <div className="form-grid" style={{ marginTop: 0 }}>
        {children}
      </div>
    </section>
  );
}

/**
 * 人群选择 + 定向名单。优惠券 / 礼包共用；邀请只认新客（下拉禁用）。
 */
function AudienceFields({
  kind,
  draft,
  patch,
  targets,
  onTargetsChange,
  customers,
  customersError,
  targetsError,
  audienceDaysError,
  audienceError,
}: {
  kind: PromotionKind;
  draft: PromotionDraft;
  patch: (p: Partial<PromotionDraft>) => void;
  targets: TargetCustomer[];
  onTargetsChange: (targets: TargetCustomer[]) => void;
  customers: TargetCustomer[] | null;
  customersError: string | null;
  targetsError?: string;
  audienceDaysError?: string;
  audienceError?: string;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const options = audienceOptionsFor(kind, draft.audience);
  const current = AUDIENCE_OPTIONS.find((option) => option.value === draft.audience);
  const sample = targets.slice(0, 2).map((item) => item.email).join("、");

  return (
    <>
      <Field
        label="人群"
        tip="由服务端判定；未登录的访客不享受任何带个人条件的优惠。"
        error={audienceError}
      >
        <select
          value={draft.audience}
          style={{ maxWidth: 360 }}
          disabled={kind === "referral"}
          onChange={(e) => {
            const audience = e.target.value as PromotionDraft["audience"];
            patch({
              audience,
              audience_days: audience === "expiring" ? (draft.audience_days ?? 7) : null,
            });
          }}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {current?.hint ? (
          <small className="hint" style={{ display: "block" }}>
            {current.hint}
          </small>
        ) : null}
        {kind === "gift" ? (
          <small className="hint" style={{ display: "block" }}>
            礼包只加在已有订阅上；没有订阅的人不会出现在货架上。
          </small>
        ) : null}
      </Field>

      {draft.audience === "specific" && (
        <Field
          label="客户名单"
          as="div"
          tip="名单里的人登录后会在自己的套餐列表看到角标与折后价；其他人看不到，名单也不公开。"
          error={targetsError}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Button onClick={() => setPickerOpen(true)}>选择客户</Button>
            <Tag>{targets.length} 位</Tag>
            {sample ? (
              <span className="hint">
                {sample}
                {targets.length > 2 ? ` …（+${targets.length - 2}）` : ""}
              </span>
            ) : (
              <span className="hint">还没有选择客户</span>
            )}
          </div>
        </Field>
      )}

      {draft.audience === "expiring" && (
        <Field
          label="N 天内到期"
          tip="到期前 N 天内可用，每天扫描一次。"
          error={audienceDaysError}
        >
          <input
            value={draft.audience_days ?? ""}
            onChange={(e) => patch({ audience_days: e.target.value ? Number(e.target.value) : null })}
            placeholder="7"
          />
        </Field>
      )}

      <TargetPickerModal
        open={pickerOpen}
        customers={customers}
        error={customersError}
        value={targets}
        onCancel={() => setPickerOpen(false)}
        onConfirm={(next) => {
          onTargetsChange(next);
          setPickerOpen(false);
        }}
      />
    </>
  );
}

function PlanScopeFields({
  draft,
  patch,
  scopeMode,
  onScopeModeChange,
  plans,
  plansError,
  locked,
  error,
  label = "适用范围",
  tip = "类型与指定套餐只能二选一；都不选 = 全部套餐。",
}: {
  draft: PromotionDraft;
  patch: (p: Partial<PromotionDraft>) => void;
  scopeMode: PlanScopeMode;
  onScopeModeChange: (mode: PlanScopeMode) => void;
  plans: PlanView[] | null;
  plansError: string | null;
  locked: boolean;
  error?: string;
  /** 礼包用「适用订阅」：按当前订阅判定，不是购买套餐 */
  label?: string;
  tip?: string;
}) {
  const planOptions = useMemo(
    () => (plans ?? []).map((plan) => ({ value: plan.plan_id, label: `${plan.name}（${plan.plan_id}）` })),
    [plans],
  );

  return (
    <Field as="div" label={label} tip={tip} error={error}>
      <Radio.Group
        value={scopeMode}
        disabled={locked}
        onChange={(e) => {
          const mode = e.target.value as PlanScopeMode;
          onScopeModeChange(mode);
          patch({ limit_plan_kinds: [], limit_plan_ids: [] });
        }}
      >
        {PLAN_SCOPE_OPTIONS.map((option) => (
          <Radio key={option.value} value={option.value}>
            {option.label}
          </Radio>
        ))}
      </Radio.Group>

      {scopeMode === "kinds" && (
        <Checkbox.Group
          style={{ marginTop: 8 }}
          disabled={locked}
          value={draft.limit_plan_kinds}
          options={PLAN_KINDS.map((kind) => ({ value: kind.value, label: kind.label }))}
          onChange={(values) => patch({ limit_plan_kinds: values as PromotionDraft["limit_plan_kinds"] })}
        />
      )}

      {scopeMode === "plans" && (
        <div style={{ marginTop: 8 }}>
          <Select
            mode="multiple"
            allowClear
            style={{ width: "100%" }}
            placeholder={plansError ? "读不到套餐目录" : "选择套餐"}
            disabled={locked || Boolean(plansError)}
            loading={plans === null && !plansError}
            value={draft.limit_plan_ids}
            options={planOptions}
            onChange={(values) => patch({ limit_plan_ids: values })}
          />
          {plansError ? (
            <small className="hint" style={{ color: "var(--warn, #b45309)" }}>
              {plansError}
            </small>
          ) : null}
          {!plansError && draft.limit_plan_kinds.length > 0 ? (
            <small className="hint" style={{ display: "block" }}>
              旧配置同时还限制了类型：{draft.limit_plan_kinds.map((k) => PLAN_KIND_LABELS[k]).join("、")}
            </small>
          ) : null}
        </div>
      )}
    </Field>
  );
}

export interface PromotionFormProps {
  draft: PromotionDraft;
  /** 兼容旧流程：草稿里已经生成过码时，实质字段锁定（新流程草稿没有码） */
  codeStats: { codes: number; active: number; capacity: number | null } | null;
  onChange: (draft: PromotionDraft) => void;
  scopeMode: PlanScopeMode;
  onScopeModeChange: (mode: PlanScopeMode) => void;
  /** 定向名单（指定客户时才有意义） */
  targets: TargetCustomer[];
  customers: TargetCustomer[] | null;
  customersError: string | null;
  onTargetsChange: (targets: TargetCustomer[]) => void;
  /** 套餐目录（指定套餐用）；null = 还没读到 */
  plans: PlanView[] | null;
  plansError: string | null;
  fieldErrors: PromotionFieldErrors;
}

/**
 * 活动表单的**内容区**（页面壳、保存按钮、未保存拦截在 `PromotionEditor`）。
 * 三种活动共用，按 `draft.kind` 只渲染相关字段。
 */
export function PromotionFormBody({
  draft,
  codeStats,
  onChange,
  scopeMode,
  onScopeModeChange,
  targets,
  customers,
  customersError,
  onTargetsChange,
  plans,
  plansError,
  fieldErrors,
}: PromotionFormProps) {
  const [amountText, setAmountText] = useState(
    draft.benefit_type === "amount" ? yuan(draft.benefit_value) : String(draft.benefit_value),
  );
  const [minText, setMinText] = useState(yuan(draft.min_subtotal_minor));

  /**
   * 一次改多个字段必须走这个 ——
   * 连着调两次 `set()` 时，第二次拿到的是**旧 draft**，会把第一次的结果覆盖掉。
   */
  const patch = (p: Partial<PromotionDraft>) => onChange({ ...draft, ...p });

  const isGift = draft.kind === "gift";
  const isCoupon = draft.kind === "coupon";
  const isReferral = draft.kind === "referral";

  /** 旧流程的草稿可能已经有码；新流程草稿永远没有码（码只在发布后生成） */
  const codesIssued = (codeStats?.active ?? 0) > 0;
  const lockReason = "旧流程已经发出码：规则已锁定。要调整请复制为新草稿。";
  const ruleDelivery = ruleDeliveryOf(draft);
  const preview = badgePreview(draft);

  return (
    <>
      {codesIssued && <div className="notice warn">{lockReason}</div>}

      {isCoupon && (
        <>
          <Section title="优惠内容">
            <Field label="减免方式" tip="立减 = 少付固定金额；折扣 = 按标价比例减。只影响这一单的应付。">
              <select
                value={draft.benefit_type}
                disabled={codesIssued}
                style={{ maxWidth: 240 }}
                onChange={(e) => {
                  const type = e.target.value as "amount" | "percent";
                  patch({ benefit_type: type, benefit_value: type === "amount" ? 300 : 20 });
                  setAmountText(type === "amount" ? "3.00" : "20");
                }}
              >
                <option value="amount">立减金额（元）</option>
                <option value="percent">按比例减（%）</option>
              </select>
            </Field>

            <Field
              label={draft.benefit_type === "amount" ? "减多少（元）" : "减百分之几"}
              tip={
                draft.benefit_type === "amount"
                  ? "按标价计算，向下取整到分。"
                  : "按标价计算，向下取整到分；100% = 全免。"
              }
              error={fieldErrors.benefit_value}
              locked={codesIssued}
            >
              <input
                value={amountText}
                inputMode="decimal"
                disabled={codesIssued}
                aria-invalid={Boolean(fieldErrors.benefit_value)}
                onChange={(e) => {
                  setAmountText(e.target.value);
                  patch({
                    benefit_value:
                      draft.benefit_type === "amount"
                        ? toMinor(e.target.value)
                        : Math.round(Number(e.target.value) || 0),
                  });
                }}
              />
              <small className="hint" style={{ display: "block" }}>
                {draft.benefit_type === "amount"
                  ? `用户少付 ¥${amountText || "0"}`
                  : `按标价${benefitText(draft)}`}
              </small>
            </Field>

            <Field
              label="最低消费（元，0 = 不限）"
              tip="订单标价达到这个金额才能用。折扣券建议设置，避免低价套餐被减到接近 0。"
              error={fieldErrors.min_subtotal_minor}
              locked={codesIssued}
            >
              <input
                value={minText}
                inputMode="decimal"
                disabled={codesIssued}
                onChange={(e) => {
                  setMinText(e.target.value);
                  patch({ min_subtotal_minor: toMinor(e.target.value) });
                }}
              />
            </Field>

            <PlanScopeFields
              draft={draft}
              patch={patch}
              scopeMode={scopeMode}
              onScopeModeChange={onScopeModeChange}
              plans={plans}
              plansError={plansError}
              locked={codesIssued}
              error={fieldErrors.limit_plan_kinds ?? fieldErrors.limit_plan_ids}
            />
          </Section>

          <Section title="谁能用">
            <AudienceFields
              kind={draft.kind}
              draft={draft}
              patch={patch}
              targets={targets}
              onTargetsChange={onTargetsChange}
              customers={customers}
              customersError={customersError}
              targetsError={fieldErrors.targets}
              audienceDaysError={fieldErrors.audience_days}
            />
          </Section>

          <Section title="用户怎么拿到">
            <Field
              as="div"
              label="送达方式"
              tip="自动展示 = 定价页直接显示折后价；凭码使用 = 用户输入码后抵扣。"
              locked={codesIssued}
            >
              <Radio.Group
                value={ruleDelivery}
                disabled={codesIssued}
                onChange={(e) => patch({ auto_apply: e.target.value === "auto" })}
                style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%", maxWidth: 760 }}
              >
                {RULE_DELIVERY_OPTIONS.map((option) => {
                  const checked = ruleDelivery === option.value;
                  return (
                    <div
                      key={option.value}
                      style={{
                        border: `1px solid ${checked ? "var(--brand)" : "var(--border)"}`,
                        borderRadius: "var(--r-sm)",
                        padding: "10px 12px",
                        background: checked ? "var(--surface-2)" : "var(--surface)",
                        // antd 的 Radio.Group 会把 font-size 归零（消掉行内空白），
                        // 卡片里自定义的 strong 会跟着变 0，这里显式恢复。
                        fontSize: 14,
                      }}
                    >
                      <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                        <Radio value={option.value} />
                        <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                          <strong style={{ fontWeight: 500 }}>{option.label}</strong>
                          <span className="hint">{option.desc}</span>
                        </span>
                      </label>

                      {checked && option.value === "auto" && (
                        <div style={{ marginTop: 10, paddingLeft: 24, maxWidth: 420 }}>
                          <Field
                            label="角标文案"
                            tip="定价页卡片上的一句话；人群限制由系统自动加在前面。留空按力度生成。"
                          >
                            <input
                              value={draft.badge_label ?? ""}
                              maxLength={40}
                              onChange={(e) => patch({ badge_label: e.target.value })}
                              placeholder={benefitText(draft)}
                            />
                            <small className="hint" style={{ display: "block" }}>
                              用户会看到：<span className="tag">{preview}</span>
                            </small>
                          </Field>
                        </div>
                      )}
                    </div>
                  );
                })}
              </Radio.Group>
            </Field>
          </Section>

          <Section title="有效期">
            <Field
              label="结束时间"
              tip="留空 = 长期。到期后角标与折扣一起消失，不需要手动下线。"
              error={fieldErrors.ends_at}
            >
              <input
                type="datetime-local"
                style={{ maxWidth: 360 }}
                value={toLocalInput(draft.ends_at)}
                onChange={(e) => patch({ ends_at: toIso(e.target.value) })}
              />
            </Field>
          </Section>

          <Collapse
            ghost
            style={{ background: "transparent" }}
            items={[
              {
                key: "advanced",
                label: "更多设置（名称 / 开始时间 / 注册时间）",
                children: (
                  <div className="form-grid" style={{ marginTop: 0 }}>
                    <Field
                      label="名称（只有后台可见）"
                      tip="留空会自动生成（人群 · 力度），结账页不会显示它。"
                    >
                      <input
                        value={draft.name}
                        maxLength={60}
                        onChange={(e) => patch({ name: e.target.value })}
                        placeholder={derivedName(draft)}
                      />
                    </Field>
                    <Field label="开始时间" tip="留空 = 立即生效。">
                      <input
                        type="datetime-local"
                        value={toLocalInput(draft.starts_at)}
                        onChange={(e) => patch({ starts_at: toIso(e.target.value) })}
                      />
                    </Field>
                    <Field label="注册 N 天内才能用（留空 = 不限）" tip="与人群叠加生效。">
                      <input
                        value={draft.new_user_within_days ?? ""}
                        inputMode="numeric"
                        onChange={(e) =>
                          patch({ new_user_within_days: e.target.value ? Number(e.target.value) : null })
                        }
                        placeholder="7"
                      />
                    </Field>
                  </div>
                ),
              },
            ]}
          />
        </>
      )}

      {isGift && (
        <>
          <Section title="礼包内容">
            <Field
              label="礼包名称（用户会在「我的礼包」里看到）"
              tip="也会用在领取通知和快照里；不能为空。"
              error={fieldErrors.name}
              locked={codesIssued}
            >
              <input
                value={draft.name}
                maxLength={60}
                disabled={codesIssued}
                onChange={(e) => patch({ name: e.target.value })}
                placeholder="新人 7 天体验"
              />
            </Field>

            <Field
              label="角标文案（可空）"
              tip="无码礼包显示在「我的礼包」卡片上；有码礼包用于领取快照/通知。"
              locked={codesIssued}
            >
              <input
                value={draft.badge_label ?? ""}
                maxLength={40}
                disabled={codesIssued}
                onChange={(e) => patch({ badge_label: e.target.value })}
                placeholder="加送 7 天"
              />
            </Field>

            <Field
              label="送天数（0 = 不送）"
              tip="只延长到期日，不碰流量；永久（无限期）订阅不受影响。"
              locked={codesIssued}
            >
              <input
                value={draft.rewards.days}
                inputMode="numeric"
                disabled={codesIssued}
                onChange={(e) => patch({ rewards: { ...draft.rewards, days: Number(e.target.value) || 0 } })}
                placeholder="7"
              />
            </Field>

            <Field
              label="送流量 GB（0 = 不送）"
              tip="只加流量，不碰到期日；不限量套餐不受影响。两个维度互相独立。"
              locked={codesIssued}
            >
              <input
                value={draft.rewards.gb}
                inputMode="decimal"
                disabled={codesIssued}
                onChange={(e) => patch({ rewards: { ...draft.rewards, gb: Number(e.target.value) || 0 } })}
                placeholder="5"
              />
            </Field>

            <Field
              label="总名额（留空 = 不限）"
              tip="礼包先到先得：抢完显示「来晚了」；券不设总名额。"
              locked={codesIssued}
            >
              <input
                value={draft.max_uses ?? ""}
                inputMode="numeric"
                disabled={codesIssued}
                onChange={(e) => patch({ max_uses: e.target.value ? Number(e.target.value) : null })}
                placeholder="200"
              />
            </Field>
          </Section>

          <Section title="谁可领">
            <AudienceFields
              kind={draft.kind}
              draft={draft}
              patch={patch}
              targets={targets}
              onTargetsChange={onTargetsChange}
              customers={customers}
              customersError={customersError}
              targetsError={fieldErrors.targets}
              audienceDaysError={fieldErrors.audience_days}
              audienceError={fieldErrors.audience}
            />
            <PlanScopeFields
              draft={draft}
              patch={patch}
              scopeMode={scopeMode}
              onScopeModeChange={onScopeModeChange}
              plans={plans}
              plansError={plansError}
              locked={codesIssued}
              label="适用订阅"
              tip="按客户当前订阅的套餐判定（不是他要买的套餐）；类型与指定套餐二选一，都不选 = 全部。"
            />
          </Section>

          <Section title="怎么领">
            <Field
              as="div"
              label="领取方式"
              tip="二选一；发布后不能换，换类型请复制为新草稿。"
              locked={codesIssued}
            >
              <Radio.Group
                value={draft.visible ? "shelf" : "code"}
                disabled={codesIssued}
                onChange={(e) => patch({ visible: e.target.value === "shelf" })}
                style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%", maxWidth: 720 }}
              >
                {GIFT_DELIVERY_OPTIONS.map((option) => {
                  const checked = (draft.visible ? "shelf" : "code") === option.value;
                  return (
                    <div
                      key={option.value}
                      style={{
                        border: `1px solid ${checked ? "var(--brand)" : "var(--border)"}`,
                        borderRadius: "var(--r-sm)",
                        padding: "10px 12px",
                        background: checked ? "var(--surface-2)" : "var(--surface)",
                        fontSize: 14,
                      }}
                    >
                      <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                        <Radio value={option.value} />
                        <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                          <strong style={{ fontWeight: 500 }}>{option.label}</strong>
                          <span className="hint">{option.desc}</span>
                        </span>
                      </label>
                    </div>
                  );
                })}
              </Radio.Group>
            </Field>
          </Section>

          <Section title="有效期">
            <Field label="开始时间" tip="留空 = 立即生效。">
              <input
                type="datetime-local"
                value={toLocalInput(draft.starts_at)}
                onChange={(e) => patch({ starts_at: toIso(e.target.value) })}
              />
            </Field>
            <Field label="结束时间" tip="留空 = 长期。">
              <input
                type="datetime-local"
                value={toLocalInput(draft.ends_at)}
                onChange={(e) => patch({ ends_at: toIso(e.target.value) })}
              />
            </Field>
          </Section>

          <Collapse
            ghost
            style={{ background: "transparent" }}
            items={[
              {
                key: "advanced",
                label: "更多设置（注册时间 / 收据邮件）",
                children: (
                  <div className="form-grid" style={{ marginTop: 0 }}>
                    <Field label="注册 N 天内才能用（留空 = 不限）" tip="与人群叠加生效。">
                      <input
                        value={draft.new_user_within_days ?? ""}
                        inputMode="numeric"
                        disabled={codesIssued}
                        onChange={(e) =>
                          patch({ new_user_within_days: e.target.value ? Number(e.target.value) : null })
                        }
                        placeholder="7"
                      />
                    </Field>
                    <Field
                      as="div"
                      label="收据邮件"
                      tip="默认不发：领完立刻在页面上看到「已到账」，邮件只会晚到且重复，还吃发信配额。"
                    >
                      <Checkbox
                        checked={draft.notify}
                        disabled={codesIssued}
                        onChange={(e) => patch({ notify: e.target.checked })}
                      >
                        领取成功后给用户发一封收据邮件
                      </Checkbox>
                    </Field>
                  </div>
                ),
              },
            ]}
          />
        </>
      )}

      {isReferral && (
        <>
          <Section title="基本信息">
            <Field
              label="邀请活动名称（会显示在推荐礼包上）"
              tip="邀请人拿到的推荐礼包会显示这个名字；不能为空。"
              error={fieldErrors.name}
              locked={codesIssued}
            >
              <input
                value={draft.name}
                maxLength={60}
                disabled={codesIssued}
                onChange={(e) => patch({ name: e.target.value })}
                placeholder="邀请好友"
              />
            </Field>

            <Field
              label="角标文案"
              tip="被邀请人在定价页 / 结账页看到的一句话，如「邀请好友首单减 5 元」。"
              error={fieldErrors.badge_label}
              locked={codesIssued}
            >
              <input
                value={draft.badge_label ?? ""}
                maxLength={40}
                disabled={codesIssued}
                onChange={(e) => patch({ badge_label: e.target.value })}
                placeholder="邀请好友首单减 5 元"
              />
            </Field>
          </Section>

          <Section title="被邀请人首单优惠券">
            <Field
              label="减免方式"
              tip="一张自动抵扣的首单优惠券：只作用于被邀请人的首单；和普通券仍然取最优，不叠加。"
              locked={codesIssued}
            >
              <select
                value={draft.benefit_type}
                disabled={codesIssued}
                style={{ maxWidth: 240 }}
                onChange={(e) => {
                  const type = e.target.value as "amount" | "percent";
                  patch({ benefit_type: type, benefit_value: type === "amount" ? 300 : 20 });
                  setAmountText(type === "amount" ? "3.00" : "20");
                }}
              >
                <option value="amount">立减金额（元）</option>
                <option value="percent">按比例减（%）</option>
              </select>
            </Field>

            <Field
              label={draft.benefit_type === "amount" ? "减多少（元）" : "减百分之几"}
              tip="按标价计算，向下取整到分。"
              error={fieldErrors.benefit_value}
              locked={codesIssued}
            >
              <input
                value={amountText}
                inputMode="decimal"
                disabled={codesIssued}
                aria-invalid={Boolean(fieldErrors.benefit_value)}
                onChange={(e) => {
                  setAmountText(e.target.value);
                  patch({
                    benefit_value:
                      draft.benefit_type === "amount"
                        ? toMinor(e.target.value)
                        : Math.round(Number(e.target.value) || 0),
                  });
                }}
              />
              <small className="hint" style={{ display: "block" }}>
                {draft.benefit_type === "amount"
                  ? `首单券让被邀请人少付 ¥${amountText || "0"}`
                  : `被邀请人首单按标价${benefitText(draft)}`}
              </small>
            </Field>
          </Section>

          <Section title="邀请人礼包">
            <Field
              label="奖励类型"
              tip="被邀请人首单支付成功后，推荐人拿一份推荐礼包（天数/GB），在「我的礼包」里自己领；只给权益，不给现金。"
            >
              <select
                value={draft.referrer_reward_type ?? "none"}
                style={{ maxWidth: 240 }}
                onChange={(e) => {
                  const type = e.target.value as "days" | "gb" | "none";
                  patch({
                    referrer_reward_type: type,
                    referrer_reward_value: type === "none" ? 0 : 7,
                  });
                }}
              >
                <option value="days">送天数</option>
                <option value="gb">送流量</option>
                <option value="none">不给奖励</option>
              </select>
            </Field>
            {draft.referrer_reward_type !== "none" && draft.referrer_reward_type !== null && (
              <Field label={draft.referrer_reward_type === "gb" ? "送多少 GB" : "送多少天"}>
                <input
                  value={draft.referrer_reward_value ?? 0}
                  inputMode="decimal"
                  onChange={(e) => patch({ referrer_reward_value: Number(e.target.value) || 0 })}
                />
              </Field>
            )}
          </Section>

          <Section title="怎么运作">
            <div
              className="hint"
              style={{ gridColumn: "1 / -1", lineHeight: 1.9 }}
            >
              被邀请人必须是新注册用户；注册时填邀请人的码（选填），首单自动参与最优优惠（和普通券取最优，不叠加）。
              <br />
              首单支付成功后，邀请人拿一份推荐礼包；被邀请人只拿首单优惠券，不再另发礼包。
              <br />
              同一时间只有一个生效邀请活动；发布后规则冻结，结束只停止新绑定。
            </div>
          </Section>
        </>
      )}

    </>
  );
}
