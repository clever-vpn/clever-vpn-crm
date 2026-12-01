/**
 * 可用线路选择弹窗。
 *
 * 线路可能很多，所以不在表单里平铺 checkbox：这里提供搜索、全选/清空、已选数量，
 * 以及「已下线但仍被套餐引用」的线路移除入口。
 *
 * 语义与后端一致：**空数组 = 全部线路**（含以后新增）。因此「全部线路」是独立开关，
 * 未勾全部且一条未选时不允许确定 —— 否则用户会以为选了「无」，实际是「全部」。
 */
import { useEffect, useMemo, useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, Space, Tag } from "antd";

import type { PlatformLine } from "../api";
import { filterLines } from "./plan-form";

export default function LinePickerModal({
  open,
  lines,
  error,
  value,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  /** `null` = 还没读到目录（加载中或读取失败） */
  lines: PlatformLine[] | null;
  error: string | null;
  /** 当前 `line_ids`；空数组 = 全部线路 */
  value: number[];
  onCancel: () => void;
  onConfirm: (ids: number[]) => void;
}) {
  const [all, setAll] = useState(value.length === 0);
  const [selected, setSelected] = useState<number[]>(value);
  const [keyword, setKeyword] = useState("");

  // 每次打开都以外部当前值为准，取消不留半截状态
  useEffect(() => {
    if (!open) return;
    setAll(value.length === 0);
    setSelected([...value]);
    setKeyword("");
  }, [open, value]);

  const catalog = lines ?? [];
  const filtered = useMemo(() => filterLines(catalog, keyword), [catalog, keyword]);
  const stale = lines ? selected.filter((id) => !catalog.some((line) => line.id === id)) : [];

  function toggle(id: number, checked: boolean): void {
    setSelected((prev) =>
      checked
        ? [...new Set([...prev, id])].sort((a, b) => a - b)
        : prev.filter((item) => item !== id),
    );
  }

  function selectFiltered(): void {
    setSelected((prev) =>
      [...new Set([...prev, ...filtered.map((line) => line.id)])].sort((a, b) => a - b),
    );
  }

  const confirmDisabled = !all && selected.length === 0;

  return (
    <Modal
      open={open}
      title="选择可用线路"
      width={560}
      okText="确定"
      cancelText="取消"
      okButtonProps={{ disabled: confirmDisabled }}
      onCancel={onCancel}
      onOk={() => onConfirm(all ? [] : [...selected].sort((a, b) => a - b))}
    >
      {error && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={`读不到线路目录：${error}`}
          description="仍可设为全部线路，或移除已下线的选择。"
        />
      )}

      <Checkbox
        checked={all}
        onChange={(e) => {
          setAll(e.target.checked);
          if (e.target.checked) setKeyword("");
        }}
      >
        全部线路（含以后新增）
      </Checkbox>
      {all && (
        <p className="hint" style={{ margin: "4px 0 0" }}>
          当前使用全部线路；取消勾选可指定线路
        </p>
      )}

      <Input.Search
        allowClear
        disabled={all}
        placeholder="搜索线路名称或 ID"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        style={{ marginTop: 12 }}
      />

      <div className="row between" style={{ marginTop: 8 }}>
        <span className="hint">{all ? "全部线路" : `已选 ${selected.length} 条`}</span>
        <Space size={4}>
          <Button
            type="text"
            size="small"
            disabled={all || selected.length === 0}
            onClick={() => setSelected([])}
          >
            清空
          </Button>
          <Button
            type="text"
            size="small"
            disabled={all || filtered.length === 0}
            onClick={selectFiltered}
          >
            全选结果
          </Button>
        </Space>
      </div>

      <div
        style={{
          maxHeight: 320,
          overflowY: "auto",
          marginTop: 8,
          padding: "0 12px",
          border: "1px solid var(--border)",
          borderRadius: "var(--r-sm)",
          opacity: all ? 0.55 : 1,
        }}
      >
        {lines === null ? (
          <p className="hint" style={{ padding: "16px 0", margin: 0 }}>
            {error ? "线路目录未加载" : "正在读取线路目录…"}
          </p>
        ) : filtered.length === 0 ? (
          <p className="empty" style={{ padding: "16px 0" }}>
            没有匹配的线路
          </p>
        ) : (
          filtered.map((line) => (
            <div
              key={line.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "8px 0",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <Checkbox
                disabled={all}
                checked={selected.includes(line.id)}
                onChange={(e) => toggle(line.id, e.target.checked)}
              />
              <span style={{ flex: 1, minWidth: 0 }}>
                {line.label ?? `线路 #${line.id}`}{" "}
                <span className="mono" style={{ fontSize: 12, color: "var(--text-weak)" }}>
                  #{line.id}
                </span>
              </span>
              {Number(line.is_default) === 1 && <Tag>缺省</Tag>}
              {line.traffic_factor != null && Number(line.traffic_factor) !== 1 && (
                <Tag>×{line.traffic_factor}</Tag>
              )}
            </div>
          ))
        )}
      </div>

      {!all && selected.length === 0 && (
        <small className="form-error" style={{ display: "block", marginTop: 6 }}>
          至少选一条，或勾选全部线路
        </small>
      )}

      {!all && stale.length > 0 && (
        <div className="row" style={{ marginTop: 8, gap: 6 }}>
          <span className="hint">已下线：</span>
          {stale.map((id) => (
            <Tag
              key={id}
              closable
              onClose={(e) => {
                e.preventDefault();
                setSelected((prev) => prev.filter((item) => item !== id));
              }}
            >
              线路 #{id}
            </Tag>
          ))}
        </div>
      )}
    </Modal>
  );
}
