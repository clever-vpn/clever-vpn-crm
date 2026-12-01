/**
 * 套餐列表（`/plans`）
 *
 * 只做列表与状态机操作；新建/编辑在独立页面（`/plans/new`、`/plans/:id/edit`）。
 * 页面不含任何价格/可买性计算：那些在服务端 `src/plans/*`，这里只渲染目录。
 */
import { useCallback, useEffect, useState } from "react";

import {
  Alert,
  Button,
  Empty,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import { PlusOutlined } from "@ant-design/icons";

import { api, ApiError, type PlanView } from "../api";
import { PLAN_NEW_PATH, navigate, planEditPath } from "../nav";
import { KINDS, planStatusOf, quotaLabel, validityLabel, yuanText } from "./plan-form";

export default function PlansList() {
  const [plans, setPlans] = useState<PlanView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** `${plan_id}:${action}`，防同一行重复点击 */
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { plans: list } = await api.plans();
      setPlans(list);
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

  async function act(plan: PlanView, action: "publish" | "retire") {
    const key = `${plan.plan_id}:${action}`;
    if (busyKey) return;
    setBusyKey(key);
    try {
      if (action === "publish") await api.publishPlan(plan.plan_id);
      else await api.retirePlan(plan.plan_id);
      message.success(action === "publish" ? "已发布" : "已下线");
      await load();
    } catch (e) {
      message.error(e instanceof ApiError ? e.message || e.code : "操作失败");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="stack">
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

      <div className="card">
        <div className="row between" style={{ marginBottom: 12 }}>
          <div>
            <Typography.Title level={5} style={{ margin: 0 }}>
              套餐
            </Typography.Title>
          </div>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate(PLAN_NEW_PATH)}>
            新建套餐
          </Button>
        </div>

        {!loading && plans !== null && plans.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="还没有套餐。先建一个草稿，发布后 App 才会展示。"
            style={{ margin: "24px 0" }}
          >
            <Button type="link" onClick={() => navigate(PLAN_NEW_PATH)}>
              新建套餐
            </Button>
          </Empty>
        ) : (
          <Table<PlanView>
            rowKey="plan_id"
            size="small"
            loading={loading}
            dataSource={plans ?? []}
            pagination={{ pageSize: 20, hideOnSinglePage: true }}
            scroll={{ x: 860 }}
            columns={[
              {
                title: "套餐",
                dataIndex: "name",
                width: 260,
                render: (name: string, plan) => (
                  <Space direction="vertical" size={0} style={{ maxWidth: 240 }}>
                    <span
                      style={{
                        display: "block",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {name}
                    </span>
                    <Typography.Text type="secondary" className="mono" style={{ fontSize: 12 }}>
                      {plan.plan_id}
                    </Typography.Text>
                  </Space>
                ),
              },
              {
                title: "类型",
                dataIndex: "kind",
                width: 110,
                render: (kind: string) =>
                  KINDS.find((k) => k.value === kind)?.label ?? kind,
              },
              {
                title: "价格",
                dataIndex: "price_minor",
                width: 120,
                align: "right",
                render: (minor: number, plan) => (
                  <Space direction="vertical" size={0}>
                    <span>¥{yuanText(minor)}</span>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {plan.currency}
                    </Typography.Text>
                  </Space>
                ),
              },
              {
                title: "额度",
                key: "quota",
                width: 120,
                render: (_: unknown, plan) => quotaLabel(plan),
              },
              {
                title: "有效期",
                key: "validity",
                width: 110,
                render: (_: unknown, plan) => validityLabel(plan),
              },
              {
                title: "设备",
                dataIndex: "licence_limit",
                width: 80,
                render: (n: number) => `${n} 台`,
              },
              {
                title: "状态",
                dataIndex: "status",
                width: 150,
                render: (status: string, plan) => {
                  const view = planStatusOf(status);
                  return (
                    <Space size={4} wrap>
                      <Tag color={view.color}>{view.text}</Tag>
                      {plan.trial && <Tag color="purple">免费试用</Tag>}
                    </Space>
                  );
                },
              },
              {
                title: "操作",
                key: "actions",
                width: 190,
                render: (_: unknown, plan) => (
                  <Space size={4} wrap>
                    <Button size="small" onClick={() => navigate(planEditPath(plan.plan_id))}>
                      编辑
                    </Button>
                    {plan.status === "draft" && (
                      <Button
                        size="small"
                        type="primary"
                        loading={busyKey === `${plan.plan_id}:publish`}
                        disabled={busyKey !== null && busyKey !== `${plan.plan_id}:publish`}
                        onClick={() => void act(plan, "publish")}
                      >
                        发布
                      </Button>
                    )}
                    {plan.status === "active" && (
                      <Popconfirm
                        title="下线这个套餐？"
                        description="只影响之后能否再卖；已售订阅按原快照执行，不受影响。"
                        okText="下线"
                        cancelText="取消"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => void act(plan, "retire")}
                      >
                        <Button
                          size="small"
                          danger
                          loading={busyKey === `${plan.plan_id}:retire`}
                          disabled={busyKey !== null && busyKey !== `${plan.plan_id}:retire`}
                        >
                          下线
                        </Button>
                      </Popconfirm>
                    )}
                  </Space>
                ),
              },
            ]}
          />
        )}
      </div>
    </div>
  );
}
