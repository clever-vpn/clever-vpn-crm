/**
 * 营销报表（`/marketing/report`）。
 *
 * 只读聚合：按活动看使用/领取 / 带动订单 / 实收 / 让利 / 新客 / 续费。
 * 底层是 redemptions（核销行）+ orders；口径见 docs/promotion.md。
 */
import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Segmented,
  Skeleton,
  Table,
  Typography,
} from "antd";
import { ReloadOutlined } from "@ant-design/icons";

import { api, ApiError, type MarketingReport, type MarketingReportRow } from "../api";
import { navigate } from "../nav";
import { promotionDetailPath } from "../promotion-route";
import { PROMOTION_STATUS, PROMOTION_TITLES } from "./promotion/constants";
import { reportWindow, type ReportRange } from "../report-window";

const yuan = (minor: number) => `¥${(minor / 100).toFixed(2)}`;
const pct = (value: number | null) => (value === null ? "—" : `${Math.round(value * 100)}%`);

function Kpi({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: "var(--r-sm)",
        padding: "12px 14px",
      }}
    >
      <div className="hint" style={{ margin: 0 }}>
        {label}
      </div>
      <div style={{ fontSize: 22, fontWeight: 600, marginTop: 2 }}>{value}</div>
      {hint ? (
        <div className="hint" style={{ marginTop: 2 }}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}

export default function MarketingReport() {
  const [range, setRange] = useState<ReportRange>("30");
  const [data, setData] = useState<MarketingReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.marketingReport(reportWindow(range)));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message || e.code : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    void load();
  }, [load]);

  const top = data
    ? data.promotions.filter((row) => row.revenue_minor > 0).slice(0, 8)
    : [];
  const maxRevenue = Math.max(1, ...top.map((row) => row.revenue_minor));

  return (
    <div className="stack">
      <div className="row between" style={{ alignItems: "flex-start" }}>
        <div>
          <Typography.Title level={5} style={{ margin: 0 }}>
            营销报表
          </Typography.Title>
          <p className="hint" style={{ margin: "2px 0 0" }}>
            哪个活动在赚钱、哪个在烧钱 · 按本机时区统计
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Segmented
            value={range}
            onChange={(value) => setRange(value as ReportRange)}
            options={[
              { label: "近 7 天", value: "7" },
              { label: "近 30 天", value: "30" },
              { label: "全部", value: "all" },
            ]}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
        </div>
      </div>

      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      )}

      {!data ? (
        <div className="card">
          <Skeleton active paragraph={{ rows: 6 }} />
        </div>
      ) : (
        <>
          <div className="card">
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                gap: 10,
              }}
            >
              <Kpi
                label="使用/领取"
                value={String(data.totals.redemptions)}
                hint={`涉及 ${yuan(data.totals.revenue_minor)} 实收`}
              />
              <Kpi
                label="让利"
                value={yuan(data.totals.discount_minor)}
                hint={
                  data.totals.discount_ratio === null
                    ? "暂无实收"
                    : `实收的 ${pct(data.totals.discount_ratio)}`
                }
              />
              <Kpi
                label="带来新客"
                value={String(data.totals.new_orders)}
                hint="首单订单"
              />
              <Kpi
                label="带来续费"
                value={String(data.totals.renew_orders)}
                hint="老客订单"
              />
            </div>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>按活动看实收</h3>
            {top.length === 0 ? (
              <p className="hint">这个时间窗内还没有实收。</p>
            ) : (
              <div style={{ display: "grid", gap: 10 }}>
                {top.map((row) => (
                  <div key={row.id}>
                    <div className="row between" style={{ gap: 12 }}>
                      <span>{row.name}</span>
                      <span className="mono">{yuan(row.revenue_minor)}</span>
                    </div>
                    <div
                      style={{
                        height: 6,
                        background: "var(--border)",
                        borderRadius: 3,
                        marginTop: 4,
                      }}
                    >
                      <div
                        style={{
                          width: `${Math.max(2, Math.round((row.revenue_minor / maxRevenue) * 100))}%`,
                          height: "100%",
                          background: "var(--brand)",
                          borderRadius: 3,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <div className="row between" style={{ marginBottom: 8 }}>
              <h3 style={{ margin: 0 }}>活动明细</h3>
              <span className="hint">
                {range === "all" ? "全部时间" : `近 ${range} 天`}
              </span>
            </div>

            {data.promotions.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="还没有已发布或已结束的活动"
                style={{ margin: "24px 0" }}
              />
            ) : (
              <Table<MarketingReportRow>
                rowKey="id"
                size="small"
                dataSource={data.promotions}
                loading={loading}
                pagination={{ pageSize: 20, hideOnSinglePage: true }}
                scroll={{ x: 760 }}
                columns={[
                  {
                    title: "活动",
                    dataIndex: "name",
                    render: (_: string, row) => (
                      <button
                        type="button"
                        className="link"
                        style={{ textAlign: "left" }}
                        onClick={() => navigate(promotionDetailPath(row.kind, row.id))}
                      >
                        <strong>{row.name}</strong>
                      </button>
                    ),
                  },
                  {
                    title: "类型",
                    dataIndex: "kind",
                    width: 90,
                    render: (_: string, row) => PROMOTION_TITLES[row.kind],
                  },
                  {
                    title: "状态",
                    dataIndex: "status",
                    width: 90,
                    render: (_: string, row) => {
                      const status = PROMOTION_STATUS[row.status] ?? {
                        label: row.status,
                        tone: "tag-dim",
                      };
                      return <span className={`tag ${status.tone}`}>{status.label}</span>;
                    },
                  },
                  { title: "使用/领取", dataIndex: "redemptions", width: 100 },
                  { title: "带动订单", dataIndex: "orders", width: 90 },
                  {
                    title: "实收",
                    dataIndex: "revenue_minor",
                    width: 110,
                    render: (value: number) => <span className="mono">{yuan(value)}</span>,
                  },
                  {
                    title: "让利",
                    dataIndex: "discount_minor",
                    width: 110,
                    render: (value: number) => (
                      <span className="mono" style={{ color: "var(--danger)" }}>
                        {yuan(value)}
                      </span>
                    ),
                  },
                  {
                    title: "新客占比",
                    dataIndex: "new_share",
                    width: 100,
                    render: (value: number | null) => pct(value),
                  },
                  {
                    title: "续费占比",
                    dataIndex: "renew_share",
                    width: 100,
                    render: (value: number | null) => pct(value),
                  },
                ]}
              />
            )}
          </div>

          <p className="hint" style={{ marginTop: 0 }}>
            口径：使用/领取 = 时间窗内已结算的记录；优惠券/邀请 = 首单券使用，礼包 = 领取。
            退款冲减实收，不撤销使用/领取与让利。
            新客 / 续费按订单支付时是否付过钱判定；礼包没有订单，占比显示 —。
            邀请只统计被邀请人的首单优惠券，推荐礼包不折金额。
          </p>
        </>
      )}
    </div>
  );
}
