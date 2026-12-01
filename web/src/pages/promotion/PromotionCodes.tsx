/**
 * 券码管理：发布之后才出现的独立业务。
 *
 * 规则只回答"自动展示还是凭码使用"；这里决定**一批码的数量与每个码的可用次数**、
 * 生成、导出、单码 / 整批作废。规则字段不在这里改。
 *
 * "共享码 / 一人一码"不是类型，只是 `(码数量, 每码可用)` 的两个口语说法：
 * 共享码 = 1 × N；一人一码 = N × 1。
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import { Alert, Button, Modal, Select, Tag, message } from "antd";

import { api, ApiError, type PromotionCodeView, type PromotionView } from "../../api";

interface BatchView {
  id: string;
  createdAt: string;
  codes: PromotionCodeView[];
  active: number;
  used: number;
  capacity: number;
  maxUses: number | "mixed";
  expiresAt: string | null | "mixed";
}

/** 快捷填充的两个常见组合（只是把两个数字填好，不是类型） */
const SHORTCUTS = [
  { label: "共享码", hint: "1 个码，多人可用", count: 1, maxUses: 100 },
  { label: "一人一码", hint: "一批码，每码 1 次", count: 10, maxUses: 1 },
];

const day = (iso: string | null): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const toIso = (local: string): string | null => (local ? new Date(local).toISOString() : null);

function groupBatches(codes: PromotionCodeView[]): BatchView[] {
  const map = new Map<string, PromotionCodeView[]>();
  for (const code of codes) {
    const key = code.batch_id ?? "（历史码）";
    const list = map.get(key) ?? [];
    list.push(code);
    map.set(key, list);
  }
  return [...map.entries()]
    .map(([id, list]) => {
      const maxUsesSet = new Set(list.map((c) => c.max_uses));
      const expiresSet = new Set(list.map((c) => c.expires_at ?? ""));
      return {
        id,
        createdAt: list.reduce((min, c) => (c.created_at < min ? c.created_at : min), list[0]!.created_at),
        codes: list,
        active: list.filter((c) => c.status === "active").length,
        used: list.reduce((n, c) => n + c.used, 0),
        // 容量只算还能用的码（作废的码不再占分发量，但历史行仍保留）
        capacity: list
          .filter((c) => c.status === "active")
          .reduce((n, c) => n + c.max_uses, 0),
        maxUses: maxUsesSet.size === 1 ? list[0]!.max_uses : ("mixed" as const),
        expiresAt: expiresSet.size === 1 ? (list[0]!.expires_at ?? null) : ("mixed" as const),
      };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function errText(e: unknown): string {
  return e instanceof ApiError ? e.message || e.code : e instanceof Error ? e.message : String(e);
}

export default function PromotionCodes({
  promotion,
  onChanged,
}: {
  promotion: PromotionView;
  onChanged?: () => void;
}) {
  const [codes, setCodes] = useState<PromotionCodeView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // 生成表单：只有两个数字，没有"类型"。
  // 默认 10 个码 × 每码 1 次（发代理最常见）；共享码用快捷填充改成 1 × 100。
  const [count, setCount] = useState(10);
  const [maxUses, setMaxUses] = useState(1);
  const [prefix, setPrefix] = useState("");
  const [note, setNote] = useState("");
  const [expiresLocal, setExpiresLocal] = useState("");

  // 列表筛选
  const [batchFilter, setBatchFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const canGenerate =
    promotion.status === "active" && !promotion.auto_apply && promotion.kind !== "referral";
  const readOnlyReason =
    promotion.kind === "gift" && promotion.auto_apply
      ? "自动展示的券不发码"
      : promotion.auto_apply
        ? "自动展示的券不发码"
        : promotion.kind === "referral"
          ? "邀请活动没有码"
          : promotion.status === "draft"
            ? "发布后才能生成码"
            : promotion.status === "ended"
              ? "活动已结束，不能再生成码"
              : null;

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.promotionCodes(promotion.id);
      setCodes(result.codes);
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [promotion.id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const batches = useMemo(() => groupBatches(codes), [codes]);
  const visibleCodes = useMemo(
    () =>
      codes.filter(
        (c) =>
          (batchFilter === "all" || (c.batch_id ?? "（历史码）") === batchFilter) &&
          (statusFilter === "all" || c.status === statusFilter),
      ),
    [codes, batchFilter, statusFilter],
  );

  const totals = useMemo(
    () => ({
      codes: codes.length,
      active: codes.filter((c) => c.status === "active").length,
      used: codes.reduce((n, c) => n + c.used, 0),
      capacity: codes
        .filter((c) => c.status === "active")
        .reduce((n, c) => n + c.max_uses, 0),
    }),
    [codes],
  );

  async function generate(): Promise<void> {
    if (busy) return;
    if (!Number.isInteger(count) || count < 1 || count > 500) {
      message.error("数量要填 1–500 的整数");
      return;
    }
    if (!Number.isInteger(maxUses) || maxUses < 1) {
      message.error("每个码的可用次数要 ≥ 1");
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.generatePromotionCodes(promotion.id, {
        count,
        max_uses: maxUses,
        prefix: prefix || null,
        note: note || null,
        expires_at: toIso(expiresLocal),
      });
      setNotice(
        result.codes.length === result.requested
          ? `已生成 ${result.codes.length} 个码`
          : `只生成了 ${result.codes.length}/${result.requested} 个（撞码重试到上限）`,
      );
      setExpiresLocal("");
      await reload();
      onChanged?.();
    } catch (e) {
      message.error(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const textOf = (list: PromotionCodeView[]): string => list.map((c) => c.code).join("\n");

  function copyCodes(list: PromotionCodeView[], label: string): void {
    void navigator.clipboard.writeText(textOf(list));
    setNotice(`已复制${label}：${list.length} 个码`);
  }

  function download(list: PromotionCodeView[], filename: string): void {
    const csv = [
      "code,状态,已用,上限,批次,备注",
      ...list.map(
        (c) =>
          `${c.code},${c.status},${c.used},${c.max_uses},${c.batch_id ?? ""},${c.note ?? ""}`,
      ),
    ].join("\n");
    const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function revokeBatch(batch: BatchView): Promise<void> {
    setBusy(true);
    try {
      const r = await api.revokePromotionCodeBatch(promotion.id, batch.id);
      setNotice(`已作废 ${r.revoked} 个码`);
      await reload();
      onChanged?.();
    } catch (e) {
      message.error(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {promotion.auto_apply && promotion.kind === "coupon" && (
        <Alert type="info" showIcon message="自动展示的券不发码：定价页直接显示折后价。" />
      )}
      {promotion.kind === "referral" && (
        <Alert type="info" showIcon message="邀请活动靠注册时填的邀请码建立关系，没有可投放的券码。" />
      )}
      {readOnlyReason && !promotion.auto_apply && promotion.kind !== "referral" && (
        <Alert type="warning" showIcon message={readOnlyReason} />
      )}

      <div className="card">
        <div className="row between" style={{ flexWrap: "wrap", gap: 8 }}>
          <div>
            <h3 style={{ margin: 0 }}>券码</h3>
            <p className="hint" style={{ margin: "4px 0 0" }}>
              {loading
                ? "加载中…"
                : `共 ${totals.codes} 个码（可用 ${totals.active}，已用 ${totals.used}，总容量 ${totals.capacity}）`}
            </p>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <Button disabled={!codes.length} onClick={() => copyCodes(codes, "全部码")}>
              复制全部
            </Button>
            <Button disabled={!codes.length} onClick={() => download(codes, `promo-codes-${promotion.id}.csv`)}>
              导出 CSV
            </Button>
          </div>
        </div>

        {error && <Alert type="error" showIcon message={error} style={{ marginTop: 12 }} />}
        {notice && <Alert type="success" showIcon message={notice} style={{ marginTop: 12 }} closable onClose={() => setNotice(null)} />}

        {canGenerate && (
          <div style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
            <h4 style={{ margin: "0 0 4px" }}>生成一批码</h4>
            <p className="hint" style={{ margin: "0 0 10px" }}>
              一批码 = <strong>{count}</strong> 个码 × 每个最多 <strong>{maxUses}</strong> 次。
              共享码 = 1 个码多人用；一人一码 = N 个码、每码 1 次。
            </p>
            <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
              <span className="hint">快捷填充：</span>
              {SHORTCUTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className="link"
                  onClick={() => {
                    setCount(item.count);
                    setMaxUses(item.maxUses);
                  }}
                >
                  {item.label}（{item.count} × {item.maxUses}）
                </button>
              ))}
            </div>

            <div className="form-grid" style={{ marginTop: 0 }}>
              <label className="field">
                <span style={{ fontSize: 12, color: "var(--text-dim)" }}>码数量</span>
                <input
                  value={count}
                  inputMode="numeric"
                  onChange={(e) => setCount(Math.max(1, Number(e.target.value) || 1))}
                />
                <small className="hint">一次最多 500 个</small>
              </label>

              <label className="field">
                <span style={{ fontSize: 12, color: "var(--text-dim)" }}>每个码最多可用几次</span>
                <input
                  value={maxUses}
                  inputMode="numeric"
                  onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))}
                />
              </label>

              <label className="field">
                <span style={{ fontSize: 12, color: "var(--text-dim)" }}>前缀（可空）</span>
                <input
                  value={prefix}
                  onChange={(e) => setPrefix(e.target.value.toUpperCase())}
                  placeholder="DOUYIN"
                />
              </label>

              <label className="field">
                <span style={{ fontSize: 12, color: "var(--text-dim)" }}>备注（发给谁 / 哪个渠道）</span>
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="抖音 11 月" />
              </label>

              <label className="field">
                <span style={{ fontSize: 12, color: "var(--text-dim)" }}>这批码的过期时间（留空 = 跟随活动）</span>
                <input
                  type="datetime-local"
                  value={expiresLocal}
                  onChange={(e) => setExpiresLocal(e.target.value)}
                />
              </label>
            </div>
            <div style={{ marginTop: 12 }}>
              <Button type="primary" loading={busy} onClick={() => void generate()}>
                生成
              </Button>
              <span className="hint" style={{ marginLeft: 8 }}>
                总容量 {count * maxUses} 次；码由系统生成，规则不受影响
              </span>
            </div>
          </div>
        )}

        {!canGenerate && readOnlyReason && !error && (
          <p className="hint" style={{ marginTop: 12 }}>{readOnlyReason}</p>
        )}
      </div>

      {batches.length > 0 && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>批次</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>批次</th>
                  <th>生成时间</th>
                  <th>码数</th>
                  <th>每码上限</th>
                  <th>已用 / 容量</th>
                  <th>状态</th>
                  <th>过期</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => (
                  <tr key={batch.id}>
                    <td className="mono wrap">{batch.id}</td>
                    <td>{day(batch.createdAt)}</td>
                    <td>{batch.codes.length}</td>
                    <td>{batch.maxUses === "mixed" ? "混合" : batch.maxUses}</td>
                    <td>
                      {batch.used} / {batch.capacity}
                    </td>
                    <td>
                      {batch.active === 0 ? (
                        <Tag>已全部作废</Tag>
                      ) : batch.active < batch.codes.length ? (
                        <Tag color="gold">部分作废</Tag>
                      ) : (
                        <Tag color="green">可用</Tag>
                      )}
                    </td>
                    <td>{batch.expiresAt === "mixed" ? "混合" : day(batch.expiresAt)}</td>
                    <td className="actions">
                      <button type="button" onClick={() => copyCodes(batch.codes, "这个批次")}>
                        复制
                      </button>
                      <button
                        type="button"
                        onClick={() => download(batch.codes, `promo-codes-${promotion.id}-${batch.id}.csv`)}
                      >
                        导出
                      </button>
                      {batch.active > 0 && batch.id !== "（历史码）" && (
                        <button
                          type="button"
                          className="danger"
                          disabled={busy}
                          onClick={() => {
                            Modal.confirm({
                              title: "作废整个批次？",
                              content: `这个批次还有 ${batch.active} 个可用码，作废后立刻失效，已使用/领取的记录不受影响。`,
                              okText: "整批作废",
                              okButtonProps: { danger: true },
                              cancelText: "取消",
                              onOk: () => revokeBatch(batch),
                            });
                          }}
                        >
                          整批作废
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {codes.length > 0 && (
        <div className="card">
          <div className="row between" style={{ flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
            <h3 style={{ margin: 0 }}>码</h3>
            <div className="row" style={{ gap: 8 }}>
              <Select
                value={batchFilter}
                onChange={setBatchFilter}
                style={{ width: 240 }}
                options={[
                  { value: "all", label: "全部批次" },
                  ...batches.map((batch) => ({ value: batch.id, label: batch.id })),
                ]}
              />
              <Select
                value={statusFilter}
                onChange={setStatusFilter}
                style={{ width: 140 }}
                options={[
                  { value: "all", label: "全部状态" },
                  { value: "active", label: "可用" },
                  { value: "revoked", label: "已作废" },
                ]}
              />
            </div>
          </div>
          <div className="table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
            <table className="table">
              <thead>
                <tr>
                  <th>码</th>
                  <th>批次</th>
                  <th>用量</th>
                  <th>状态</th>
                  <th>过期</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {visibleCodes.map((code) => (
                  <tr key={code.id}>
                    <td className="mono">{code.code}</td>
                    <td className="mono wrap">{code.batch_id ?? "（历史码）"}</td>
                    <td>
                      {code.used} / {code.max_uses}
                    </td>
                    <td>{code.status === "active" ? "可用" : "已作废"}</td>
                    <td>{code.expires_at ? day(code.expires_at) : "跟随活动"}</td>
                    <td className="actions">
                      {code.status === "active" && (
                        <button
                          type="button"
                          className="danger"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await api.revokePromotionCode(promotion.id, code.id);
                              setNotice("已作废 1 个码");
                              await reload();
                              onChanged?.();
                            } catch (e) {
                              message.error(errText(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          作废
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {visibleCodes.length === 0 && <p className="hint">没有符合筛选的码。</p>}
        </div>
      )}
    </div>
  );
}
