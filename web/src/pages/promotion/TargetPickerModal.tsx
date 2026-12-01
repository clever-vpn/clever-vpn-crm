/**
 * 定向券的「客户名单」选择器。
 *
 * 名单可能上千人，所以不在表单里平铺：这里提供搜索、全选当前结果、已选数量。
 * 语义与后端一致：名单是**整体替换**（PUT `/promotions/{id}/targets`）；
 * 名单为空时定向券没人能用，所以「确定」在零选择时禁用。
 *
 * 结构照 `LinePickerModal.tsx`：打开时以外部当前值为准，取消不留半截状态；
 * 已被删除的客户（有 id、不在目录里）单独列出来，允许移除。
 */
import { useEffect, useMemo, useState } from "react";

import { Alert, Checkbox, Input, Modal, Space, Tag } from "antd";

import { filterCustomers } from "./promotion-form";

import type { TargetCustomer } from "./promotion-form";

export default function TargetPickerModal({
  open,
  customers,
  error,
  value,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  /** `null` = 还没读到客户目录（加载中或读取失败） */
  customers: TargetCustomer[] | null;
  error: string | null;
  /** 当前名单 */
  value: TargetCustomer[];
  onCancel: () => void;
  onConfirm: (targets: TargetCustomer[]) => void;
}) {
  const [selected, setSelected] = useState<TargetCustomer[]>(value);
  const [keyword, setKeyword] = useState("");

  // 每次打开都以外部当前值为准，取消不留半截状态
  useEffect(() => {
    if (!open) return;
    setSelected([...value]);
    setKeyword("");
  }, [open, value]);

  const catalog = useMemo(() => customers ?? [], [customers]);
  const filtered = useMemo(() => filterCustomers(catalog, keyword), [catalog, keyword]);
  const stale = customers ? selected.filter((c) => !catalog.some((x) => x.id === c.id)) : [];

  function toggle(customer: TargetCustomer, checked: boolean): void {
    setSelected((prev) =>
      checked
        ? prev.some((item) => item.id === customer.id)
          ? prev
          : [...prev, customer]
        : prev.filter((item) => item.id !== customer.id),
    );
  }

  function selectFiltered(): void {
    setSelected((prev) => {
      const ids = new Set(prev.map((item) => item.id));
      return [...prev, ...filtered.filter((item) => !ids.has(item.id))];
    });
  }

  return (
    <Modal
      open={open}
      title="选择客户"
      width={560}
      okText="确定"
      cancelText="取消"
      okButtonProps={{ disabled: selected.length === 0 }}
      onCancel={onCancel}
      onOk={() => onConfirm(selected)}
    >
      {error && <Alert type="warning" showIcon message={error} style={{ marginBottom: 12 }} />}

      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Input
          allowClear
          value={keyword}
          placeholder="搜索邮箱 / 名称"
          onChange={(e) => setKeyword(e.target.value)}
        />

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Tag>已选 {selected.length} 位</Tag>
          <span style={{ flex: 1 }} />
          <button type="button" className="link" onClick={selectFiltered} disabled={!filtered.length}>
            全选当前结果
          </button>
          <button type="button" className="link" onClick={() => setSelected([])} disabled={!selected.length}>
            清空
          </button>
        </div>

        {stale.length > 0 && (
          <Alert
            type="warning"
            showIcon
            message={`有 ${stale.length} 位客户已不在客户目录里（选中即保留，点掉即移除）`}
          />
        )}

        <div style={{ maxHeight: 320, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 8 }}>
          {customers === null && !error ? (
            <p className="hint" style={{ margin: 12 }}>加载中…</p>
          ) : filtered.length === 0 ? (
            <p className="hint" style={{ margin: 12 }}>没有匹配的客户</p>
          ) : (
            filtered.map((customer) => {
              const checked = selected.some((item) => item.id === customer.id);
              return (
                <label
                  key={customer.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 12px",
                    borderBottom: "1px solid var(--border)",
                    cursor: "pointer",
                  }}
                >
                  <Checkbox checked={checked} onChange={(e) => toggle(customer, e.target.checked)} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {customer.email}
                    </span>
                    {customer.display_name && (
                      <span className="hint" style={{ display: "block" }}>{customer.display_name}</span>
                    )}
                  </span>
                </label>
              );
            })
          )}
        </div>
      </Space>
    </Modal>
  );
}
