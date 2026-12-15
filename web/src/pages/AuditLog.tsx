/**
 * 审计日志：只读的管理员操作记录。
 *
 * 从设置页拆出来：它不是配置项，而是排查/追责入口。
 */
import { useEffect, useState } from "react";
import { Alert, Select, Table, Typography } from "antd";

import { api, type AuditEntry } from "../api";
import { SettingsCard, errorText } from "./settings/shared";

const ACTION_LABELS: Record<string, string> = {
  setup: "初始化",
  login: "登录",
  login_failed: "登录失败",
  login_totp_failed: "2FA 验证失败",
  logout: "退出登录",
  password_changed: "修改密码",
  session_revoked: "吊销会话",
  totp_enabled: "开启两步验证",
  totp_disabled: "关闭两步验证",
  customer_created: "新建客户",
  customer_updated: "修改客户",
  customer_lines_updated: "修改客户线路",
  review_code_set: "设置审核码",
  review_code_cleared: "清空审核码",
  subscription_created: "手工开通订阅",
  subscription_updated: "修改订阅",
  subscription_settled: "订阅结算",
  order_refunded: "订单退款",
  order_polled: "手动查单",
  promotion_created: "新建活动",
  promotion_updated: "修改活动",
  promotion_published: "发布活动",
  promotion_ended: "结束活动",
  promotion_deleted: "删除活动",
  promotion_duplicated: "复制活动",
  promotion_codes_generated: "生成券码",
  promotion_codes_revoked: "作废券码",
  promotion_targets_updated: "更新活动名单",
  plan_created: "新建套餐",
  plan_updated: "修改套餐",
  plan_published: "发布套餐",
  plan_retired: "下线套餐",
  plan_duplicated: "复制套餐",
  site_published: "发布站点",
  site_rolled_back: "回滚站点",
  site_settings_saved: "保存站点设置",
  domain_bound: "绑定域名",
  domain_unbound: "解绑域名",
  domain_checked: "检查域名",
  settings_updated: "修改设置",
  gateway_created: "新建支付网关",
  gateway_updated: "修改支付网关",
  gateway_deleted: "删除支付网关",
  gateway_tested: "测试支付网关",
  store_created: "新建商店渠道",
  store_updated: "修改商店渠道",
  store_deleted: "删除商店渠道",
};

const actionLabel = (action: string) => ACTION_LABELS[action] ?? action;

export default function AuditLog() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [limit, setLimit] = useState(50);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    try {
      const res = await api.audit(limit);
      setEntries(res.entries);
      setError("");
    } catch (err) {
      setError(errorText(err, "无法加载审计日志"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [limit]);

  return (
    <div className="stack">
      <div>
        <Typography.Title level={5} style={{ margin: 0 }}>
          审计日志
        </Typography.Title>
        <p className="hint" style={{ margin: "2px 0 0" }}>
          管理员操作记录，只读。
        </p>
      </div>

      {error && <Alert type="error" showIcon message={error} />}

      <SettingsCard
        title="最近记录"
        actions={
          <>
            <Select
              value={limit}
              style={{ width: 112 }}
              onChange={setLimit}
              options={[
                { value: 50, label: "最近 50 条" },
                { value: 100, label: "最近 100 条" },
                { value: 200, label: "最近 200 条" },
              ]}
            />
            <button type="button" onClick={() => void load()} disabled={loading}>
              {loading ? "刷新中…" : "刷新"}
            </button>
          </>
        }
        description="登录、安全操作、客户与订单变更。"
      >
        <Table<AuditEntry>
          rowKey={(entry, index) => `${entry.at}-${index ?? 0}`}
          size="small"
          dataSource={entries}
          loading={loading}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          columns={[
            {
              title: "时间",
              dataIndex: "at",
              width: 180,
              render: (value: string) => new Date(value).toLocaleString(),
            },
            { title: "操作者", dataIndex: "actor", width: 180 },
            {
              title: "动作",
              dataIndex: "action",
              width: 150,
              render: (value: string) => actionLabel(value),
            },
            {
              title: "目标",
              dataIndex: "target",
              width: 140,
              render: (value: string | null) => (value ? <code>{value}</code> : "—"),
            },
            {
              title: "详情",
              dataIndex: "detail",
              render: (value: string | null) => (
                <span style={{ whiteSpace: "pre-wrap" }}>
                  {value && value !== "null" ? value : "—"}
                </span>
              ),
            },
          ]}
        />
      </SettingsCard>
    </div>
  );
}
