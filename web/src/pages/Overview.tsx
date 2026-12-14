import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Skeleton,
  Table,
  Tag,
  Typography,
  theme as antdTheme,
} from "antd";
import { ReloadOutlined, RightOutlined } from "@ant-design/icons";

import {
  ApiError,
  api,
  type AdminOrder,
  type Overview as OverviewData,
  type OverviewExpiring,
} from "../api";
import { navigate } from "../nav";
import { orderStatusOf } from "../order-status";
import { localTodayWindow } from "../overview-window";

const yuan = (minor: number) => `¥${(minor / 100).toFixed(2)}`;
const day = (iso: string) => iso.slice(0, 10);
const when = (iso: string) =>
  new Date(iso).toLocaleString([], {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
/** 「还有几天到期」：按小时向上取整，今天到期显示 0 */
const daysLeft = (iso: string) =>
  Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));

/**
 * 概览（`/`）。
 *
 * 一个端点拿全：计数、最近订单、即将到期。**「今日」用浏览器本地时区**算窗口
 * （见 `overview-window.ts`），服务端只负责按窗口聚合。
 */
export default function Overview() {
  const { token } = antdTheme.useToken();
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.overview(localTodayWindow()));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message || e.code : "加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 全新租户第一次进后台：自动铺一次示例（草稿套餐 / 新客券 / 邀请奖励 / 自测网关）。
   * 零点击、失败静默 —— 示例没铺上是小事，绝不能挡住概览。
   */
  useEffect(() => {
    if (!data?.onboarding?.needed) return;
    let alive = true;
    void (async () => {
      try {
        const res = await api.seedOnboarding();
        if (alive && res.seeded) await load();
      } catch {
        /* 静默：下次进后台会再试 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [data?.onboarding?.needed, load]);

  const netIncome = data
    ? data.orders.revenue_minor - data.orders.refunds_minor
    : 0;

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <Typography.Title level={5} style={{ margin: 0 }}>
            概览
          </Typography.Title>
          <p className="hint" style={{ margin: "2px 0 0" }}>
            今日按本机时区统计 · 收入已扣退款，不含渠道手续费
          </p>
        </div>
        <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
          刷新
        </Button>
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
          <div className="kpi-grid">
            <div className="kpi tint-blue">
              <span className="label">客户总数</span>
              <span className="value">{data.customers.total}</span>
              <span className="sub">
                有效订阅 {data.subscriptions.active} / 共 {data.subscriptions.total}
              </span>
            </div>
            <div className="kpi tint-green">
              <span className="label">今日新增客户</span>
              <span className="value">{data.customers.created_in_window}</span>
              <span className="sub">按本机时区自然日</span>
            </div>
            <div className={`kpi ${netIncome < 0 ? "tint-rose bad" : "tint-purple"}`}>
              <span className="label">今日收入</span>
              <span className="value">{yuan(netIncome)}</span>
              <span className="sub">
                收款 {yuan(data.orders.revenue_minor)} · 退款{" "}
                {yuan(data.orders.refunds_minor)} · {data.orders.paid_in_window} 笔
              </span>
            </div>
            <div className={`kpi ${data.orders.provisioning > 0 ? "tint-orange" : "tint-cyan"}`}>
              <span className="label">待处理订单</span>
              <span className="value">{data.orders.provisioning}</span>
              <span className="sub">
                待发放 {data.orders.provisioning} · 待支付 {data.orders.pending}
              </span>
            </div>
          </div>

          <div className="split">
            <div className="card">
              <div className="card-head">
                <div className="left">
                  <h3>最近订单</h3>
                </div>
                <Button type="text" size="small" onClick={() => navigate("/orders")}>
                  查看全部 <RightOutlined />
                </Button>
              </div>
              {data.recent_orders.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="还没有订单"
                  style={{ margin: "16px 0" }}
                />
              ) : (
                <Table<AdminOrder>
                  rowKey="id"
                  size="small"
                  pagination={false}
                  scroll={{ x: 440 }}
                  dataSource={data.recent_orders}
                  columns={[
                    {
                      title: "时间",
                      dataIndex: "created_at",
                      width: 120,
                      render: (iso: string) => (
                        <span style={{ fontSize: 12 }}>{when(iso)}</span>
                      ),
                    },
                    {
                      title: "客户",
                      dataIndex: "email",
                      ellipsis: true,
                      render: (email: string | null, order) => email ?? `#${order.customer_id}`,
                    },
                    {
                      title: "金额",
                      dataIndex: "amount_minor",
                      width: 96,
                      align: "right",
                      render: (minor: number) => yuan(minor),
                    },
                    {
                      title: "状态",
                      dataIndex: "status",
                      width: 92,
                      render: (status: string) => {
                        const view = orderStatusOf(status);
                        return <Tag color={view.color}>{view.text}</Tag>;
                      },
                    },
                  ]}
                />
              )}
            </div>

            <div className="card">
              <div className="card-head">
                <div className="left">
                  <h3>即将到期</h3>
                  <Tag color={data.subscriptions.expiring_7d > 0 ? "orange" : "default"}>
                    7 天内 {data.subscriptions.expiring_7d}
                  </Tag>
                </div>
                <Button type="text" size="small" onClick={() => navigate("/customers")}>
                  查看全部 <RightOutlined />
                </Button>
              </div>
              {data.expiring.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="7 天内没有到期客户"
                  style={{ margin: "16px 0" }}
                />
              ) : (
                <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                  {data.expiring.map((row: OverviewExpiring) => {
                    const left = daysLeft(row.expires_at);
                    return (
                      <li
                        key={row.customer_id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 12,
                          padding: "10px 0",
                          borderBottom: `1px solid ${token.colorBorderSecondary}`,
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <Typography.Text
                            ellipsis
                            style={{ display: "block", fontSize: 13 }}
                          >
                            {row.email}
                          </Typography.Text>
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            {row.plan_name ?? row.plan_id}
                          </Typography.Text>
                        </div>
                        <span className={`tag ${left <= 3 ? "tag-warn" : "tag-info"}`}>
                          {day(row.expires_at)} · {left} 天后
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
