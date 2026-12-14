/**
 * 套餐编辑页（`/plans/new`、`/plans/:id/edit`）
 *
 * 与列表页分离：这里只有表单，保存后回列表。
 * 页面**不含业务计算**：落账规则与可买性都在服务端（`src/plans/*`），这里只负责收集输入。
 *
 * 交互约定：
 *   - 解释一律进 label 旁的 `?`，不在页面上写长句；
 *   - 「上架方式」不再是用户选项：勾免费试用 = hidden，其余 = public（见 `normalizeDraft`）；
 *   - 线路很多，用弹窗选择（`LinePickerModal`），不内联平铺。
 */
import { useEffect, useRef, useState } from "react";

import {
  Alert,
  Button,
  Checkbox,
  Modal,
  Skeleton,
  Tag,
  Tooltip,
  Typography,
  message,
} from "antd";
import {
  ArrowLeftOutlined,
  QuestionCircleOutlined,
  SaveOutlined,
} from "@ant-design/icons";

import {
  api,
  ApiError,
  type PlanDraft,
  type PlanKind,
  type PlanView,
  type PlatformLine,
} from "../api";
import { PLAN_LIST_PATH, navigate, setNavGuard } from "../nav";
import LinePickerModal from "./LinePickerModal";
import {
  KINDS,
  SALES_CHANNEL_OPTIONS,
  WEB_METHODS,
  channelsFromSelection,
  draftForKind,
  draftFromPlan,
  emptyDraft,
  normalizeDraft,
  planStatusOf,
  selectedLineLabels,
  updateWebMethods,
  validatePlanDraft,
  type PlanDraftErrors,
} from "./plan-form";

const FIELD_LABELS: Record<keyof PlanDraftErrors, string> = {
  id: "ID",
  name: "名称",
  price_minor: "价格",
  term_days: "有效期",
  monthly_quota_gb: "每月额度",
  traffic_gb: "流量",
  validity_days: "有效期",
  trial: "免费试用",
  sales_channels: "售卖渠道",
  apple_product_id: "Apple 商品 ID",
  google_product_id: "Google 商品 ID",
};

/** 服务端 `invalid_plan` 的 `errors[]` 也要能显示，否则用户只看到 "invalid_plan" */
const ERROR_TEXT: Record<string, string> = {
  plan_exists: "这个 ID 已被占用（可能刚在别处创建）",
  plan_not_found: "套餐不存在或已删除",
};

function errorList(e: unknown): string[] {
  if (e instanceof ApiError) {
    const raw = e.body?.errors;
    if (Array.isArray(raw)) {
      const list = raw.filter((item): item is string => typeof item === "string");
      if (list.length > 0) return list;
    }
    if (e.message && e.message !== e.code) return [e.message];
    return [ERROR_TEXT[e.code] ?? e.code];
  }
  return [String(e)];
}

/** 解释性文案统一收进 `?`，hover/聚焦才展开 */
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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="card">
      <h3 style={{ margin: 0 }}>{title}</h3>
      <div className="form-grid">{children}</div>
    </div>
  );
}

function Field({
  label,
  tip,
  error,
  as = "label",
  children,
}: {
  label: string;
  tip?: React.ReactNode;
  error?: string;
  /** 多个控件（如 Checkbox.Group）用 div，避免点标签误触第一个控件 */
  as?: "label" | "div";
  children: React.ReactNode;
}) {
  const Wrapper = as;
  return (
    <Wrapper className="field" style={{ marginBottom: 0 }}>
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

export default function PlanEditor({ mode, id }: { mode: "new" | "edit"; id?: string }) {
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  /** 编辑目标（含状态）；新建为 null */
  const [original, setOriginal] = useState<PlanView | null>(null);
  const [plans, setPlans] = useState<PlanView[]>([]);
  const [lines, setLines] = useState<PlatformLine[] | null>(null);
  const [linesError, setLinesError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveErrors, setSaveErrors] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<PlanDraftErrors>({});
  /** 顶部「有 N 项需要修正」可关闭；字段下的错误仍然保留 */
  const [fieldSummaryVisible, setFieldSummaryVisible] = useState(false);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);

  const [leaveOpen, setLeaveOpen] = useState(false);
  const [pendingNavHref, setPendingNavHref] = useState<string | null>(null);

  // ── 加载：列表（找目标/查重）+ 线路目录（失败不阻塞保存）──
  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setLoadError(null);
      setSaveErrors([]);
      setFieldErrors({});
      setFieldSummaryVisible(false);

      if (mode === "edit" && !id) {
        setLoadError("缺少套餐 ID");
        setLoading(false);
        return;
      }

      const [plansResult, linesResult] = await Promise.allSettled([
        api.plans(),
        api.platformLines(),
      ]);
      if (!alive) return;

      if (linesResult.status === "fulfilled") {
        setLines(linesResult.value.lines);
        setLinesError(null);
      } else {
        setLines(null);
        setLinesError(
          linesResult.reason instanceof ApiError
            ? linesResult.reason.message || linesResult.reason.code
            : "读不到线路目录",
        );
      }

      let next: PlanDraft | null = null;
      if (plansResult.status === "fulfilled") {
        setPlans(plansResult.value.plans);
        if (mode === "edit") {
          const target = plansResult.value.plans.find((plan) => plan.plan_id === id);
          if (!target) {
            setLoadError("套餐不存在或已删除");
          } else {
            setOriginal(target);
            next = normalizeDraft(draftFromPlan(target));
          }
        }
      } else if (mode === "edit") {
        setLoadError(
          plansResult.reason instanceof ApiError
            ? plansResult.reason.message || plansResult.reason.code
            : "加载失败",
        );
      } else {
        // 新建不依赖列表：读不到只是不能提前提示重名
        setPlans([]);
      }

      if (mode === "new") {
        setOriginal(null);
        next = emptyDraft();
      }

      setDraft(next);
      dirtyRef.current = false;
      setDirty(false);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [mode, id]);

  // ── 未保存拦截：侧栏/面包屑/后退 + 关标签页 ──
  useEffect(
    () =>
      setNavGuard((href) => {
        if (!dirtyRef.current) return true;
        setPendingNavHref(href);
        setLeaveOpen(true);
        return false;
      }),
    [],
  );

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  function markDirty(): void {
    setSaveErrors([]);
    if (dirtyRef.current) return;
    dirtyRef.current = true;
    setDirty(true);
  }

  function replaceDraft(next: PlanDraft): void {
    setDraft(next);
    markDirty();
  }

  function update(patch: Partial<PlanDraft>): void {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    markDirty();
    setFieldErrors((prev) => {
      const cleared = new Set<keyof PlanDraftErrors>(
        Object.keys(patch) as (keyof PlanDraftErrors)[],
      );
      // 改渠道/商品 ID 会同时解决这些校验
      if ("sales_channels" in patch) {
        cleared.add("sales_channels");
        cleared.add("apple_product_id");
        cleared.add("google_product_id");
      }
      if ("store_product_id" in patch) {
        cleared.add("apple_product_id");
        cleared.add("google_product_id");
      }
      if (![...cleared].some((key) => key in prev)) return prev;
      const next = { ...prev };
      for (const key of cleared) delete next[key];
      return next;
    });
  }

  function set<K extends keyof PlanDraft>(key: K, value: PlanDraft[K]): void {
    update({ [key]: value } as Partial<PlanDraft>);
  }

  function cancel(): void {
    if (dirtyRef.current) {
      setPendingNavHref(PLAN_LIST_PATH);
      setLeaveOpen(true);
      return;
    }
    navigate(PLAN_LIST_PATH);
  }

  function leaveWithoutSaving(): void {
    const href = pendingNavHref ?? PLAN_LIST_PATH;
    dirtyRef.current = false;
    setDirty(false);
    setLeaveOpen(false);
    setPendingNavHref(null);
    navigate(href);
  }

  async function save(): Promise<void> {
    if (!draft || busy) return;
    const payload = normalizeDraft({ ...draft, id: draft.id.trim(), name: draft.name.trim() });
    const errors = validatePlanDraft(payload);

    if (mode === "new" && !errors.id) {
      const taken = plans.find((plan) => plan.plan_id === payload.id);
      if (taken) errors.id = `这个 ID 已被「${taken.name}」占用`;
    }

    setFieldErrors(errors);
    setFieldSummaryVisible(Object.keys(errors).length > 0);
    if (Object.keys(errors).length > 0) {
      setSaveErrors([]);
      message.error("还有需要修正的字段");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    setBusy(true);
    setSaveErrors([]);
    try {
      if (mode === "edit") await api.updatePlan(payload.id, payload);
      else await api.createPlan(payload);
      dirtyRef.current = false;
      setDirty(false);
      message.success(mode === "edit" ? "已保存" : "已保存（草稿）");
      navigate(PLAN_LIST_PATH);
    } catch (e) {
      setSaveErrors(errorList(e));
      message.error("保存失败");
      // 错误条在页面顶部；用户可能是在底部 sticky 操作条点的保存
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally {
      setBusy(false);
    }
  }


  if (loading) {
    return (
      <div className="card">
        <Skeleton active paragraph={{ rows: 8 }} />
      </div>
    );
  }

  if (loadError || !draft) {
    return (
      <div className="stack">
        <Alert type="error" showIcon message={loadError ?? "套餐不存在或已删除"} />
        <div>
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(PLAN_LIST_PATH)}>
            返回列表
          </Button>
        </div>
      </div>
    );
  }

  const status = original ? planStatusOf(original.status) : null;
  const selectedChannels = draft.sales_channels.map((channel) => channel.channel);
  const webMethods =
    draft.sales_channels.find((channel) => channel.channel === "web_checkout")?.methods ?? [];
  const fieldErrorCount = Object.keys(fieldErrors).length;

  const lineLabels = selectedLineLabels(lines ?? [], draft.line_ids);
  const lineSummary =
    draft.line_ids.length === 0
      ? "全部线路"
      : `已选 ${lineLabels.length} 条：${lineLabels.slice(0, 3).join("、")}${
          lineLabels.length > 3 ? "…" : ""
        }`;

  return (
    <div className="stack">
      {/* 顶部操作条：滚动时保存始终可达；不放解释文字 */}
      <div
        className="card"
        style={{
          position: "sticky",
          top: 56,
          zIndex: 10,
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
          padding: "10px 16px",
        }}
      >
        <Tooltip title="返回列表">
          <Button type="text" icon={<ArrowLeftOutlined />} aria-label="返回列表" onClick={cancel} />
        </Tooltip>
        <Typography.Title level={5} style={{ margin: 0 }}>
          {mode === "new" ? "新建套餐" : "编辑套餐"}
        </Typography.Title>
        {status && <Tag color={status.color}>{status.text}</Tag>}
        {draft.trial && <Tag color="purple">免费试用</Tag>}
        {dirty && <Tag color="gold">未保存</Tag>}
        <div style={{ flex: 1 }} />
        <Button type="primary" icon={<SaveOutlined />} loading={busy} onClick={() => void save()}>
          保存
        </Button>
      </div>

      {saveErrors.length > 0 && (
        <Alert
          type="error"
          showIcon
          closable
          onClose={() => setSaveErrors([])}
          message="保存失败"
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {saveErrors.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          }
        />
      )}

      {fieldErrorCount > 0 && fieldSummaryVisible && (
        <Alert
          type="warning"
          showIcon
          closable
          onClose={() => setFieldSummaryVisible(false)}
          message={`有 ${fieldErrorCount} 项需要修正`}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {(Object.keys(fieldErrors) as (keyof PlanDraftErrors)[]).map((key) => (
                <li key={key}>
                  {FIELD_LABELS[key]}：{fieldErrors[key]}
                </li>
              ))}
            </ul>
          }
        />
      )}

      <Section title="基本信息">
        <Field
          label="ID"
          tip={
            mode === "edit"
              ? "创建后不可修改"
              : "小写字母、数字、下划线或短横线，2–40 位；创建后不可修改"
          }
          error={fieldErrors.id}
        >
          <input
            value={draft.id}
            disabled={mode === "edit"}
            aria-invalid={Boolean(fieldErrors.id)}
            onChange={(e) => set("id", e.target.value)}
            placeholder="p_monthly_100g"
          />
        </Field>

        <Field label="名称" error={fieldErrors.name}>
          <input
            value={draft.name}
            aria-invalid={Boolean(fieldErrors.name)}
            onChange={(e) => set("name", e.target.value)}
            placeholder="月付 · 100GB · 1 设备"
            maxLength={60}
          />
        </Field>

        <Field
          label="类型"
          tip="周期：有到期日与每月额度；流量：一次性 GB；加购包：叠加在周期套餐上"
        >
          <select
            value={draft.kind}
            onChange={(e) => {
              const kind = e.target.value as PlanKind;
              replaceDraft(draftForKind(draft, kind));
              setFieldErrors({});
            }}
          >
            {KINDS.map((kind) => (
              <option key={kind.value} value={kind.value}>
                {kind.label}
              </option>
            ))}
          </select>
        </Field>

        <Field label="设备数" tip="平台限制 1–3 台">
          <select
            value={draft.licence_limit}
            onChange={(e) => set("licence_limit", Number(e.target.value))}
          >
            <option value={1}>1 台</option>
            <option value={2}>2 台</option>
            <option value={3}>3 台</option>
          </select>
        </Field>

        <Field label="价格（元）" error={fieldErrors.price_minor}>
          <input
            type="number"
            min={0}
            step="0.01"
            disabled={draft.trial}
            value={(draft.price_minor / 100).toString()}
            aria-invalid={Boolean(fieldErrors.price_minor)}
            onChange={(e) => set("price_minor", Math.round(Number(e.target.value || 0) * 100))}
          />
        </Field>

        <Field
          label="免费试用"
          tip="注册时自动开通；全库只能一个；价格强制 0 元，且不会出现在售卖列表"
          error={fieldErrors.trial}
        >
          <Checkbox
            checked={draft.trial}
            disabled={draft.kind !== "period"}
            onChange={(e) => {
              const trial = e.target.checked;
              replaceDraft(
                normalizeDraft({
                  ...draft,
                  trial,
                  price_minor: trial ? 0 : draft.price_minor,
                }),
              );
            }}
          >
            启用
          </Checkbox>
        </Field>
      </Section>

      <Section title="权益与有效期">
        {draft.kind === "period" && (
          <>
            <Field label="有效期（天）" tip="从购买时刻起算的总时长，到期即失效" error={fieldErrors.term_days}>
              <input
                type="number"
                min={1}
                value={draft.term_days ?? 30}
                aria-invalid={Boolean(fieldErrors.term_days)}
                onChange={(e) => set("term_days", Number(e.target.value))}
              />
            </Field>
            <Field
              label="每月额度（GB）"
              tip="留空 = 不限量；每月按购买日重置"
              error={fieldErrors.monthly_quota_gb}
            >
              <input
                type="number"
                min={0}
                placeholder="不限量"
                value={draft.monthly_quota_gb ?? ""}
                aria-invalid={Boolean(fieldErrors.monthly_quota_gb)}
                onChange={(e) =>
                  set("monthly_quota_gb", e.target.value === "" ? null : Number(e.target.value))
                }
              />
            </Field>
          </>
        )}

        {draft.kind !== "period" && (
          <Field label="流量（GB）" tip="整包可用量" error={fieldErrors.traffic_gb}>
            <input
              type="number"
              min={1}
              value={draft.traffic_gb ?? ""}
              aria-invalid={Boolean(fieldErrors.traffic_gb)}
              onChange={(e) =>
                set("traffic_gb", e.target.value === "" ? null : Number(e.target.value))
              }
            />
          </Field>
        )}

        {draft.kind === "traffic" && (
          <Field label="有效期（天）" tip="留空 = 永久" error={fieldErrors.validity_days}>
            <input
              type="number"
              min={1}
              placeholder="永久"
              value={draft.validity_days ?? ""}
              aria-invalid={Boolean(fieldErrors.validity_days)}
              onChange={(e) =>
                set("validity_days", e.target.value === "" ? null : Number(e.target.value))
              }
            />
          </Field>
        )}
      </Section>

      {/* 试用套餐不售卖：整段隐藏，只保留试用开关上的说明 */}
      {!draft.trial && (
        <Section title="售卖">
          <div
            style={{
              gridColumn: "1 / -1",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 12,
                color: "var(--text-dim)",
              }}
            >
              售卖渠道
              <Tip>可多选：同一套餐可以同时在网页和商店卖</Tip>
            </span>

            {SALES_CHANNEL_OPTIONS.map((option) => {
              const checked = selectedChannels.includes(option.value);
              return (
                <div
                  key={option.value}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: "var(--r-sm)",
                    padding: "10px 12px",
                    background: checked ? "var(--surface-2)" : "var(--surface)",
                  }}
                >
                  <Checkbox
                    checked={checked}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...selectedChannels, option.value]
                        : selectedChannels.filter((value) => value !== option.value);
                      set("sales_channels", channelsFromSelection(draft, next));
                    }}
                  >
                    {option.label}
                  </Checkbox>

                  {checked && option.value === "web_checkout" && (
                    <div style={{ marginTop: 10, paddingLeft: 24 }}>
                      <Field
                        as="div"
                        label="支付方式"
                        tip="只列已启用的支付方式；一个都不勾 = 网页不可买"
                      >
                        <Checkbox.Group
                          value={webMethods}
                          options={WEB_METHODS.map((method) => ({
                            value: method.value,
                            label: method.label,
                          }))}
                          onChange={(values) =>
                            set("sales_channels", updateWebMethods(draft, values as string[]))
                          }
                        />
                      </Field>
                    </div>
                  )}

                  {checked && option.value === "apple_iap" && (
                    <div style={{ marginTop: 10, paddingLeft: 24 }}>
                      <Field
                        label="商品 ID"
                        tip="在 App Store Connect 创建，原样填入"
                        error={fieldErrors.apple_product_id}
                      >
                        <input
                          value={draft.store_product_id.apple ?? ""}
                          aria-invalid={Boolean(fieldErrors.apple_product_id)}
                          onChange={(e) =>
                            set("store_product_id", {
                              ...draft.store_product_id,
                              apple: e.target.value,
                            })
                          }
                          placeholder="vpn.period.100g.month"
                        />
                      </Field>
                    </div>
                  )}

                  {checked && option.value === "google_play" && (
                    <div style={{ marginTop: 10, paddingLeft: 24 }}>
                      <Field
                        label="商品 ID"
                        tip="在 Google Play Console 创建，原样填入"
                        error={fieldErrors.google_product_id}
                      >
                        <input
                          value={draft.store_product_id.google ?? ""}
                          aria-invalid={Boolean(fieldErrors.google_product_id)}
                          onChange={(e) =>
                            set("store_product_id", {
                              ...draft.store_product_id,
                              google: e.target.value,
                            })
                          }
                          placeholder="vpn_period_100g_month"
                        />
                      </Field>
                    </div>
                  )}
                </div>
              );
            })}

            {fieldErrors.sales_channels && (
              <small className="form-error" role="alert">
                {fieldErrors.sales_channels}
              </small>
            )}
          </div>
        </Section>
      )}

      <div className="card">
        <div className="row between" style={{ marginBottom: 4 }}>
          <div className="row">
            <h3 style={{ margin: 0 }}>可用线路</h3>
            <Tip>不选 = 全部线路（含以后新增）</Tip>
          </div>
          <Button onClick={() => setPickerOpen(true)}>选择线路</Button>
        </div>
        <p style={{ margin: "4px 0 0", color: "var(--text-dim)", fontSize: 13 }}>{lineSummary}</p>
      </div>

      <LinePickerModal
        open={pickerOpen}
        lines={lines}
        error={linesError}
        value={draft.line_ids}
        onCancel={() => setPickerOpen(false)}
        onConfirm={(ids) => {
          set("line_ids", ids);
          setPickerOpen(false);
        }}
      />

      <Modal
        open={leaveOpen}
        title="离开当前编辑？"
        okText="放弃修改"
        cancelText="继续编辑"
        okButtonProps={{ danger: true }}
        onOk={leaveWithoutSaving}
        onCancel={() => {
          setLeaveOpen(false);
          setPendingNavHref(null);
        }}
      >
        <Typography.Paragraph style={{ margin: 0 }}>
          有未保存的修改。离开后这些修改不会保存。
        </Typography.Paragraph>
      </Modal>
    </div>
  );
}
