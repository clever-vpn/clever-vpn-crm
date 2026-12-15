/**
 * 审核码管理（设置分组下的低频页面）。
 *
 * 默认只列已启用审核码的客户；按邮箱搜索可以找到任意客户并启用。
 * 审核码只是 App Store 审核账号的备用登录入口，订阅仍在客户页管理。
 */
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Form, Input, Modal, Table, Typography, message } from "antd";

import { api, type AdminCustomer } from "../api";
import { SettingsCard, errorText } from "./settings/shared";

export default function ReviewCodes() {
  const [rows, setRows] = useState<AdminCustomer[]>([]);
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [target, setTarget] = useState<AdminCustomer | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{ review_code: string }>();

  const load = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const { customers } = await api.customers(q ? { q } : { review: true });
      setRows(customers);
      setError("");
    } catch (err) {
      setError(errorText(err, "无法读取审核码"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load("");
  }, [load]);

  function search(value: string) {
    const next = value.trim();
    setQuery(next);
    void load(next);
  }

  function openEdit(customer: AdminCustomer) {
    setTarget(customer);
    form.setFieldsValue({ review_code: customer.review_code ?? "" });
    setEditOpen(true);
  }

  async function submit() {
    if (!target) return;
    const v = await form.validateFields();
    const code = (v.review_code ?? "").trim();
    setSaving(true);
    try {
      await api.setReviewCode(target.id, code === "" ? null : code);
      message.success(code === "" ? "已停止审核码" : "已保存审核码");
      setEditOpen(false);
      await load(query);
    } catch (err) {
      message.error(errorText(err, "保存失败"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack">
      <div>
        <Typography.Title level={5} style={{ margin: 0 }}>
          审核码管理
        </Typography.Title>
        <p className="hint" style={{ margin: "2px 0 0" }}>
          App Store 审核账号的备用登录码。默认显示已启用的审核码；输入邮箱可查找任意客户。
          审核账号的订阅仍在「客户」页开通。
        </p>
      </div>

      {error && <Alert type="error" showIcon message={error} />}

      <SettingsCard
        title={query ? "搜索结果" : "已启用审核码"}
        description="只用于 App Store 审核；审核结束后请清空审核码。"
        actions={
          <Button onClick={() => void load(query)} loading={loading}>
            刷新
          </Button>
        }
      >
        <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
          <Input.Search
            style={{ flex: "1 1 260px", maxWidth: 420 }}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onSearch={search}
            allowClear
            placeholder="按客户邮箱搜索"
            enterButton="搜索"
          />
          {query && (
            <Button
              onClick={() => {
                setKeyword("");
                search("");
              }}
            >
              显示已启用
            </Button>
          )}
        </div>

        <Table<AdminCustomer>
          rowKey="id"
          size="small"
          dataSource={rows}
          loading={loading}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          locale={{ emptyText: query ? "没有匹配的客户" : "还没有启用审核码" }}
          columns={[
            { title: "客户邮箱", dataIndex: "email" },
            {
              title: "审核码",
              dataIndex: "review_code",
              render: (code: string | null) =>
                code ? (
                  <Typography.Text code copyable>
                    {code}
                  </Typography.Text>
                ) : (
                  <Typography.Text type="secondary">未启用</Typography.Text>
                ),
            },
            {
              title: "操作",
              key: "actions",
              width: 100,
              render: (_, c) => (
                <Button size="small" onClick={() => openEdit(c)}>
                  {c.review_code ? "编辑" : "启用"}
                </Button>
              ),
            },
          ]}
        />
      </SettingsCard>

      <Modal
        open={editOpen}
        title={target ? `审核码：${target.email}` : "审核码"}
        onCancel={() => setEditOpen(false)}
        onOk={() => void submit()}
        confirmLoading={saving}
        okText="保存"
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>
          填 6 位数字即启用：该账号在邮箱验证码之外，也能用这个码登录（可重复使用）。
          留空并保存即停止，之后只能走邮箱验证码。停止不会退出已经登录的设备，也不影响订阅。
        </Typography.Paragraph>
        <Form form={form} layout="vertical">
          <Form.Item
            label="审核码（留空 = 停止）"
            name="review_code"
            rules={[
              {
                validator: async (_, value) => {
                  const code = String(value ?? "").trim();
                  if (code && !/^\d{6}$/.test(code)) {
                    throw new Error("审核码必须是 6 位数字；留空表示停止");
                  }
                },
              },
            ]}
          >
            <Input placeholder="6 位数字" maxLength={6} inputMode="numeric" />
          </Form.Item>
        </Form>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          只给 App Store 审核员使用：把邮箱和这里的码填进审核备注。
        </Typography.Paragraph>
      </Modal>
    </div>
  );
}
