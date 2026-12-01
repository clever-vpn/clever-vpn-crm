/**
 * 营销活动编辑页（只有草稿能进来）
 *
 * 发布是分界线：**草稿可编辑；发布后规则冻结**，只能结束 / 延期 / 加名额 / 管理券码 /
 * 复制为新草稿。码不在这一页：码在发布后的详情页「券码」tab 里生成和管理。
 *
 * 本文件负责加载、保存、未保存拦截与定向名单；表单内容在 `promotion/Form.tsx`。
 */
import { useEffect, useRef, useState } from "react";

import { Alert, Button, Modal, Skeleton, Tag, Tooltip, Typography, message } from "antd";
import { ArrowLeftOutlined, SaveOutlined } from "@ant-design/icons";

import {
  api,
  ApiError,
  type PlanView,
  type PromotionDraft,
  type PromotionKind,
  type PromotionView,
} from "../api";
import { navigate, promotionDetailPath, promotionListPath, setNavGuard } from "../nav";
import { PromotionFormBody } from "./promotion/Form";
import {
  FIELD_LABELS,
  derivedBadge,
  derivedName,
  emptyDraft,
  planScopeOf,
  summaryLine,
  validatePromotionDraft,
} from "./promotion/promotion-form";
import type {
  PlanScopeMode,
  PromotionFieldErrors,
  TargetCustomer,
} from "./promotion/promotion-form";
import { PROMOTION_STATUS, PROMOTION_TITLES } from "./promotion/constants";

const ERROR_TEXT: Record<string, string> = {
  promotion_not_found: "活动不存在或已删除",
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

const toTarget = (c: { id: number; email: string; display_name: string | null }): TargetCustomer => ({
  id: c.id,
  email: c.email,
  display_name: c.display_name,
});

export default function PromotionEditor({
  kind,
  mode,
  id,
}: {
  kind: PromotionKind;
  mode: "new" | "edit";
  id?: number;
}) {
  const [draft, setDraft] = useState<PromotionDraft | null>(null);
  const [original, setOriginal] = useState<PromotionView | null>(null);
  const [codeStats, setCodeStats] = useState<{
    codes: number;
    active: number;
    capacity: number | null;
  } | null>(null);
  /** 直接打开一个已发布活动的编辑 URL：不报错，引导去详情 */
  const [published, setPublished] = useState<PromotionView | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveErrors, setSaveErrors] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<PromotionFieldErrors>({});
  const [fieldSummaryVisible, setFieldSummaryVisible] = useState(false);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);

  const [scopeMode, setScopeMode] = useState<PlanScopeMode>("all");
  const [targets, setTargets] = useState<TargetCustomer[]>([]);
  const [targetsLoaded, setTargetsLoaded] = useState(true);
  const [customers, setCustomers] = useState<TargetCustomer[] | null>(null);
  const [customersError, setCustomersError] = useState<string | null>(null);
  const [plans, setPlans] = useState<PlanView[] | null>(null);
  const [plansError, setPlansError] = useState<string | null>(null);

  const [leaveOpen, setLeaveOpen] = useState(false);
  const [pendingNavHref, setPendingNavHref] = useState<string | null>(null);

  const listPath = promotionListPath(kind);

  // ── 套餐目录：指定套餐用；失败只禁用该模式，不阻塞保存 ──
  useEffect(() => {
    let alive = true;
    api
      .plans()
      .then((result) => {
        if (!alive) return;
        setPlans(result.plans);
        setPlansError(null);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setPlans(null);
        setPlansError(e instanceof ApiError ? e.message || e.code : "读不到套餐目录");
      });
    return () => {
      alive = false;
    };
  }, []);

  // ── 客户目录：只在需要选名单时加载 ──
  const wantsTargets = draft?.audience === "specific";
  useEffect(() => {
    if (!wantsTargets || customers !== null) return;
    let alive = true;
    api
      .customers()
      .then((result) => {
        if (!alive) return;
        setCustomers(result.customers.map(toTarget));
        setCustomersError(null);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setCustomers(null);
        setCustomersError(e instanceof ApiError ? e.message || e.code : "读不到客户目录");
      });
    return () => {
      alive = false;
    };
  }, [wantsTargets, customers]);

  // ── 加载：列表里找到目标（无单条端点）；新建用空草稿；非草稿引导到详情 ──
  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setLoadError(null);
      setSaveErrors([]);
      setFieldErrors({});
      setFieldSummaryVisible(false);
      setDraft(null);
      setOriginal(null);
      setPublished(null);
      setCodeStats(null);
      setTargets([]);
      setTargetsLoaded(true);

      if (mode === "edit" && !id) {
        setLoadError("缺少活动 ID");
        setLoading(false);
        return;
      }

      try {
        const { promotions } = await api.promotions();
        if (!alive) return;
        if (mode === "new") {
          const next = emptyDraft(kind);
          setDraft(next);
          setScopeMode(planScopeOf(next).mode);
        } else {
          const target = promotions.find((p) => p.id === id && p.kind === kind);
          if (!target) {
            setLoadError("活动不存在或已删除");
          } else if (target.status !== "draft") {
            // 发布即冻结：编辑 URL 对已发布活动只做引导
            setPublished(target);
          } else {
            const {
              id: _id,
              status: _status,
              uses: _uses,
              badge_label_full: _full,
              code_stats: _stats,
              ...rest
            } = target;
            const next: PromotionDraft = { ...rest, badge_label: rest.badge_label ?? "" };
            setOriginal(target);
            setCodeStats(target.code_stats ?? null);
            setDraft(next);
            setScopeMode(planScopeOf(next).mode);

            if (next.audience === "specific") {
              setTargetsLoaded(false);
              try {
                const result = await api.promotionTargets(target.id);
                if (!alive) return;
                setTargets(result.customers.map(toTarget));
                setTargetsLoaded(true);
              } catch {
                if (!alive) return;
                setTargetsLoaded(false);
              }
            }
          }
        }
        dirtyRef.current = false;
        setDirty(false);
      } catch (e) {
        if (!alive) return;
        setLoadError(errorList(e)[0] ?? "加载失败");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [kind, mode, id]);

  // ── 未保存拦截 ──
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

  function updateDraft(next: PromotionDraft): void {
    setDraft(next);
    setFieldErrors({});
    markDirty();
  }

  function cancel(): void {
    if (dirtyRef.current) {
      setPendingNavHref(listPath);
      setLeaveOpen(true);
      return;
    }
    navigate(listPath);
  }

  function leaveWithoutSaving(): void {
    const href = pendingNavHref ?? listPath;
    dirtyRef.current = false;
    setDirty(false);
    setLeaveOpen(false);
    setPendingNavHref(null);
    navigate(href);
  }

  /** 保存时把可空字段补齐：名称 / 自动券角标 */
  function payloadOf(next: PromotionDraft): PromotionDraft {
    return {
      ...next,
      // 名称只有后台可见；优惠券留空时自动派生。礼包 / 邀请仍要求填。
      name: next.name.trim() || (next.kind === "coupon" ? derivedName(next) : ""),
      badge_label: next.auto_apply
        ? (next.badge_label ?? "").trim() || derivedBadge(next)
        : next.badge_label,
    };
  }

  async function save(): Promise<void> {
    if (!draft || busy) return;

    const errors = validatePromotionDraft(draft, {
      scopeMode,
      targetCount: targets.length,
      targetsLoaded,
    });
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
    const payload = payloadOf(draft);
    try {
      const saved =
        mode === "edit" && original
          ? (await api.updatePromotion(original.id, payload)).promotion
          : (await api.createPromotion(payload)).promotion;

      // 名单属于规则：先存规则，再整体替换名单（新建时活动已有 id）
      if (payload.audience === "specific") {
        try {
          await api.setPromotionTargets(
            saved.id,
            targets.map((target) => target.id),
          );
        } catch {
          message.warning("活动已保存，但名单保存失败；请在编辑页重试");
          dirtyRef.current = false;
          setDirty(false);
          navigate(promotionDetailPath(kind, saved.id));
          return;
        }
      }

      dirtyRef.current = false;
      setDirty(false);
      message.success("已保存（草稿，发布后生效）");
      navigate(promotionDetailPath(kind, saved.id));
    } catch (e) {
      setSaveErrors(errorList(e));
      message.error("保存失败");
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

  if (published) {
    return (
      <div className="stack">
        <div className="card">
          <h3 style={{ marginTop: 0 }}>已发布的活动不能再编辑</h3>
          <p className="hint">发布即冻结：要调整规则，请复制为新草稿；线上活动请用「结束 / 延期 / 加名额」。</p>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <Button type="primary" onClick={() => navigate(promotionDetailPath(kind, published.id))}>
              查看详情
            </Button>
            <Button
              onClick={async () => {
                try {
                  const created = await api.duplicatePromotion(published.id);
                  message.success("已复制为新草稿");
                  navigate(promotionDetailPath(kind, created.promotion.id));
                } catch (e) {
                  message.error(errorList(e)[0] ?? "复制失败");
                }
              }}
            >
              复制为新草稿
            </Button>
            <Button onClick={() => navigate(listPath)}>返回列表</Button>
          </div>
        </div>
      </div>
    );
  }

  if (loadError || !draft) {
    return (
      <div className="stack">
        <Alert type="error" showIcon message={loadError ?? "活动不存在或已删除"} />
        <div>
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(listPath)}>
            返回列表
          </Button>
        </div>
      </div>
    );
  }

  const status = original ? PROMOTION_STATUS[original.status] : null;
  const fieldErrorCount = Object.keys(fieldErrors).length;
  const summary = summaryLine(draft, {
    scopeMode,
    targetCount: targets.length,
    targetsLoaded,
  });

  return (
    <div className="stack">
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
          {mode === "new" ? `新建${PROMOTION_TITLES[kind]}` : `编辑${PROMOTION_TITLES[kind]}`}
        </Typography.Title>
        {status && <Tag color={original?.status === "active" ? "green" : original?.status === "ended" ? "default" : "gold"}>{status.label}</Tag>}
        {dirty && <Tag color="gold">未保存</Tag>}
        <div style={{ flex: 1 }} />
        <Button type="primary" icon={<SaveOutlined />} loading={busy} onClick={() => void save()}>
          保存
        </Button>
        <div
          style={{
            flexBasis: "100%",
            fontSize: 12,
            color: "var(--text-dim)",
            borderTop: "1px solid var(--border)",
            paddingTop: 6,
          }}
        >
          {summary}
        </div>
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
              {(Object.keys(fieldErrors) as (keyof PromotionFieldErrors)[]).map((key) => (
                <li key={key}>
                  {FIELD_LABELS[key]}：{fieldErrors[key]}
                </li>
              ))}
            </ul>
          }
        />
      )}

      <PromotionFormBody
        key={`${kind}-${mode}-${original?.id ?? "new"}`}
        draft={draft}
        codeStats={codeStats}
        scopeMode={scopeMode}
        targets={targets}
        customers={customers}
        customersError={customersError}
        plans={plans}
        plansError={plansError}
        fieldErrors={fieldErrors}
        onChange={updateDraft}
        onScopeModeChange={(next) => {
          setScopeMode(next);
          markDirty();
        }}
        onTargetsChange={(next) => {
          setTargets(next);
          setFieldErrors({});
          markDirty();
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
