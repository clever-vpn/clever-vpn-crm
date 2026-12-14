import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Collapse,
  Form,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";

import {
  api,
  ApiError,
  type DomainCheck,
  type DomainCheckStep,
  type DomainDnsRecord,
  type DomainKind,
  type DomainStatus,
  type DomainView,
  type DomainsView,
  type DnsProvider,
  type StepStatus,
} from "../api";

/**
 * 域名：提交域名 → 按「状态检查」的卡片加 DNS 记录。
 *
 * 状态页是**操作卡不是说明书**：一条记录一行、每步一句动作，已完成折成一行。
 * 检查全部在 CRM：cf-api 只提供绑定和原始 CF 状态。页面只留两个动作：
 * 状态检查 / 删除；解析明细只在排障态显示。
 */
const STATUS_META: Record<DomainStatus, { color: string; text: string }> = {
  pending_check: { color: "default", text: "待检查" },
  needs_action: { color: "gold", text: "待设置" },
  wait: { color: "blue", text: "等待生效" },
  ready: { color: "green", text: "已生效" },
  manual: { color: "orange", text: "需处理" },
  failed: { color: "red", text: "验证失败" },
  unknown: { color: "default", text: "暂时无法检查" },
};

const STEP_META: Record<StepStatus, { color: string; text: string }> = {
  done: { color: "green", text: "已完成" },
  todo: { color: "gold", text: "待完成" },
  wait: { color: "blue", text: "已检测到，等待生效" },
  unknown: { color: "default", text: "暂时无法检查" },
  manual: { color: "orange", text: "需要平台处理" },
};

const STEP_TITLE: Record<DomainCheckStep["id"], string> = {
  traffic: "域名指向",
  dcv: "证书验证",
  ownership: "归属验证",
};

/** 在哪儿改：两条记录在同一个控制台，所以只写一次、放横幅里 */
const whereLine = (provider: DnsProvider): string =>
  provider === "cloudflare"
    ? "在 Cloudflare → DNS → Records 添加，然后点「重新检查」。"
    : "在你的域名注册商 / DNS 服务商后台 → 解析设置 添加，然后点「重新检查」。";

/** 代理要求只跟「哪一步 + 谁的 DNS」有关；颜色跟着词走 —— 橙云橙、灰云灰 */
function proxyOf(
  id: DomainCheckStep["id"],
  provider: DnsProvider,
): { text: string; color: string } | null {
  if (provider !== "cloudflare") return null;
  if (id === "traffic") return { text: "橙云", color: "orange" };
  if (id === "dcv") return { text: "灰云", color: "default" };
  return null;
}

const errText = (e: unknown, fallback: string): string =>
  e instanceof ApiError && e.message ? e.message : fallback;

const fmtTime = (iso: string | null): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : `${d.toLocaleDateString()} ${d.toLocaleTimeString().slice(0, 5)}`;
};

const fmtDate = (iso: string | null): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString();
};

/** 只做即时提示；权威校验在 cf-api（这里放宽，避免误伤 punycode / 长域名） */
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** 一条记录 = 一行：类型 主机 → 值，**主机与记录值各自可复制** */
function RecordRow({
  record,
  proxy,
}: {
  record: DomainDnsRecord;
  proxy: { text: string; color: string } | null;
}) {
  return (
    <Space size={6} wrap align="center">
      <Tag style={{ marginInlineEnd: 0 }}>{record.type}</Tag>
      <Typography.Text
        code
        copyable={{ text: record.name, tooltips: ["复制主机记录", "已复制"] }}
        style={{ fontSize: 13 }}
      >
        {record.name}
      </Typography.Text>
      <span style={{ color: "#8c8c8c" }}>→</span>
      <Typography.Text
        code
        copyable={{ text: record.value, tooltips: ["复制记录值", "已复制"] }}
        style={{ wordBreak: "break-all", fontSize: 13 }}
      >
        {record.value}
      </Typography.Text>
      {proxy && (
        <Tag color={proxy.color} style={{ marginInlineEnd: 0 }}>
          {proxy.text}
        </Tag>
      )}
    </Space>
  );
}

/** 给客服看的原始解析结果：只在排障态（failed / manual / unknown）出现 */
function DnsTable({ records }: { records: DomainDnsRecord[] }) {
  return (
    <Table
      rowKey={(r) => `${r.type}:${r.name}:${r.value}`}
      size="small"
      pagination={false}
      dataSource={records}
      columns={[
        { title: "类型", dataIndex: "type", width: 82 },
        {
          title: "主机记录",
          dataIndex: "name",
          render: (v: string) => <code style={{ wordBreak: "break-all" }}>{v}</code>,
        },
        {
          title: "记录值",
          dataIndex: "value",
          render: (v: string) => <code style={{ wordBreak: "break-all" }}>{v}</code>,
        },
      ]}
    />
  );
}

function DetailTables({ steps }: { steps: DomainCheckStep[] }) {
  const withActual = steps.filter((s) => s.actual.length > 0);
  if (withActual.length === 0) return null;
  return (
    <Space direction="vertical" size={10} style={{ width: "100%" }}>
      {withActual.map((s) => (
        <div key={s.id}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {STEP_TITLE[s.id]}
          </Typography.Text>
          <DnsTable records={s.actual} />
        </div>
      ))}
    </Space>
  );
}

/**
 * 一张操作卡：记录行 +（需要动手时）一句动作。
 *
 * 记录行在所有状态都显示 —— 验证通过后租户仍要对照自己配了什么、换 DNS 时照抄。
 * 状态只决定两件事：左侧是标签还是 ✓/等生效，要不要给动作句。
 */
function StepCard({
  step,
  index,
  provider,
}: {
  step: DomainCheckStep;
  index?: number;
  provider: DnsProvider;
}) {
  const actionable = step.status === "todo" || step.status === "manual" || step.status === "unknown";
  const title = STEP_TITLE[step.id];

  return (
    <div
      style={
        actionable
          ? { border: "1px solid #e8ebf0", borderRadius: 8, padding: "10px 12px", background: "#fff" }
          : { padding: "4px 2px", color: "#8c8c8c" }
      }
    >
      <Space size={8} wrap align="center">
        <Typography.Text strong={actionable} type={actionable ? undefined : "secondary"}>
          {index !== undefined ? `${index} ` : ""}
          {title}
        </Typography.Text>
        {step.status === "done" && (
          <Typography.Text type="success" style={{ fontSize: 12 }}>
            ✓
          </Typography.Text>
        )}
        {step.status === "wait" && (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            等生效
          </Typography.Text>
        )}
        {actionable && <Tag color={STEP_META[step.status].color}>{STEP_META[step.status].text}</Tag>}
      </Space>
      {step.expected && (
        <div style={{ marginTop: 6 }}>
          <RecordRow record={step.expected} proxy={proxyOf(step.id, provider)} />
        </div>
      )}
      {actionable && step.fix && (
        <Typography.Text type="warning" style={{ display: "block", marginTop: 6, fontSize: 12 }}>
          {step.fix}
        </Typography.Text>
      )}
    </div>
  );
}

function CheckModal({
  domain,
  onClose,
  onChanged,
}: {
  domain: DomainView | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [check, setCheck] = useState<DomainCheck | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hostname = domain?.hostname ?? null;

  const run = useCallback(async (host: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.checkDomain(host);
      setCheck(res.check);
      onChanged();
    } catch (e) {
      setCheck(null);
      setError(errText(e, "暂时查不到，稍后重试"));
    } finally {
      setLoading(false);
    }
  }, [onChanged]);

  useEffect(() => {
    if (!hostname) {
      setCheck(null);
      setError(null);
      return;
    }
    setCheck(null);
    void run(hostname);
  }, [hostname, run]);

  const steps = check?.steps ?? [];
  // 归属验证只是「一直不生效」时的备用，不参与步骤序号与“还差几条”
  const main = steps.filter((s) => s.id !== "ownership");
  const ownershipStep = steps.find((s) => s.id === "ownership") ?? null;
  const todoCount = main.filter((s) => s.status === "todo").length;
  const provider: DnsProvider = check?.provider ?? "unknown";
  // 原始解析值只在排障时给——常态下它长得很像“要你添加的记录”，会误导
  const showDetail =
    check !== null &&
    (check.status === "failed" || check.status === "manual" || check.status === "unknown");

  const banner = (() => {
    if (!check) {
      return error ? (
        <Alert type="error" showIcon message="暂时查不到" description={error} />
      ) : (
        <Alert type="info" showIcon message="正在检查…" />
      );
    }
    switch (check.status) {
      case "ready":
        return (
          <Alert
            type="success"
            showIcon
            message="已生效"
            description={
              check.cert_expires_at
                ? `证书 ${fmtDate(check.cert_expires_at)} 到期，自动续期`
                : "证书到期会自动续期"
            }
          />
        );
      case "needs_action":
        return (
          <Alert
            type="info"
            showIcon
            message={`还差 ${todoCount} 条记录`}
            description={whereLine(provider)}
          />
        );
      case "wait":
        return (
          <Alert
            type="info"
            showIcon
            message="已添加，等 1–5 分钟生效"
            description={ownershipStep ? "一直不生效？展开下面的归属验证。" : undefined}
          />
        );
      case "manual":
        return (
          <Alert type="warning" showIcon message="需要我们来处理" description="请联系客服，不要动现有记录。" />
        );
      case "failed":
        return (
          <Alert type="error" showIcon message="验证失败" description="把下面的记录发给客服。" />
        );
      default:
        return <Alert type="info" showIcon message="暂时查不到" description="稍后点「重新检查」。" />;
    }
  })();

  return (
    <Modal
      open={domain !== null}
      title={hostname ? `域名状态 · ${hostname}` : "域名状态"}
      width={720}
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>关闭</Button>
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            loading={loading}
            disabled={!hostname}
            onClick={() => hostname && void run(hostname)}
          >
            重新检查
          </Button>
        </Space>
      }
    >
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        {banner}
        {check &&
          main.map((step, i) => (
            <StepCard key={step.id} step={step} index={i + 1} provider={provider} />
          ))}
        {ownershipStep && (
          <Collapse
            ghost
            size="small"
            items={[
              {
                key: "ownership",
                label: "还没生效？补一条归属记录",
                children: <StepCard step={ownershipStep} provider={provider} />,
              },
            ]}
          />
        )}
        {showDetail && steps.some((s) => s.actual.length > 0) && (
          <Collapse
            ghost
            size="small"
            items={[
              {
                key: "detail",
                label: "当前 DNS 解析结果",
                children: (
                  <Space direction="vertical" size={8} style={{ width: "100%" }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      这些是你域名现在的实际解析值，不是要你添加的记录。
                    </Typography.Text>
                    <DetailTables steps={steps} />
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Space>
    </Modal>
  );
}

function AddDomainModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (domain: DomainView) => void;
}) {
  const [form] = Form.useForm<{ hostname: string; kind: DomainKind }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      form.setFieldsValue({ hostname: "", kind: "site" });
      setError(null);
    }
  }, [open, form]);

  const submit = async (): Promise<void> => {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    const hostname = values.hostname.trim().toLowerCase();
    if (!HOST_RE.test(hostname)) {
      setError("请填写有效域名，例如 www.example.com");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.addDomain({ hostname, kind: values.kind });
      onCreated(res.domain);
      onClose();
    } catch (e) {
      setError(errText(e, "添加失败，请稍后重试"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="添加域名"
      width={520}
      onCancel={onClose}
      onOk={() => void submit()}
      okText="添加并查看步骤"
      confirmLoading={busy}
    >
      <Form form={form} layout="vertical" initialValues={{ kind: "site" }}>
        <Form.Item
          name="hostname"
          label="域名"
          rules={[{ required: true, message: "请填写域名" }]}
          extra="添加后系统会自动判断 DNS 服务商，并生成需要你做的步骤。"
        >
          <Input placeholder="www.example.com" autoFocus onPressEnter={() => void submit()} />
        </Form.Item>
        <Form.Item name="kind" label="用途" rules={[{ required: true }]}>
          <Radio.Group>
            <Radio.Button value="site">品牌网站</Radio.Button>
            <Radio.Button value="crm">后台登录</Radio.Button>
          </Radio.Group>
        </Form.Item>
      </Form>
      {error && <Alert type="error" showIcon message={error} />}
    </Modal>
  );
}

export default function Domains() {
  const [data, setData] = useState<DomainsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [checkTarget, setCheckTarget] = useState<DomainView | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.domains());
    } catch (e) {
      message.error(errText(e, "加载域名失败"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCheckChanged = useCallback(() => {
    void load();
  }, [load]);

  const remove = async (hostname: string): Promise<void> => {
    try {
      await api.removeDomain(hostname);
      message.success("已删除");
      if (checkTarget?.hostname === hostname) setCheckTarget(null);
      await load();
    } catch (e) {
      message.error(errText(e, "删除失败"));
    }
  };

  const domains = data?.domains ?? [];

  if (data && data.supported === false) {
    return (
      <Alert
        type="info"
        showIcon
        message="当前是自部署模式"
        description={data.reason ?? "自定义域名由你自己管理，后台不参与托管绑定。"}
      />
    );
  }

  return (
    <Space direction="vertical" size="large" style={{ width: "100%" }}>
      <Alert
        type="info"
        showIcon
        message="添加域名后，按「状态检查」加两条 DNS 记录"
        description="加完点「重新检查」。原来的默认地址一直可用。"
      />

      {data?.defaults && (
        <Typography.Text type="secondary">
          默认后台地址：<code>{data.defaults.crm}</code> · 默认站点地址：
          <code>{data.defaults.site}</code>
        </Typography.Text>
      )}

      <Space style={{ width: "100%", justifyContent: "space-between" }}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          已绑定域名
        </Typography.Title>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setAddOpen(true)}>
          添加域名
        </Button>
      </Space>

      <Table<DomainView>
        rowKey="hostname"
        loading={loading}
        dataSource={domains}
        pagination={false}
        locale={{ emptyText: "还没有绑定域名" }}
        columns={[
          {
            title: "域名",
            dataIndex: "hostname",
            render: (hostname: string, d) => (
              <div>
                <Typography.Text strong>{hostname}</Typography.Text>
                {d.status === "ready" && (
                  <div style={{ fontSize: 12, marginTop: 2 }}>
                    <a href={`https://${hostname}`} target="_blank" rel="noreferrer">
                      打开{d.kind === "crm" ? "后台" : "网站"}
                    </a>
                  </div>
                )}
              </div>
            ),
          },
          {
            title: "用途",
            dataIndex: "kind",
            width: 100,
            render: (kind: DomainKind) => (
              <Tag color={kind === "crm" ? "purple" : "blue"}>
                {kind === "crm" ? "后台" : "网站"}
              </Tag>
            ),
          },
          {
            title: "状态",
            dataIndex: "status",
            width: 160,
            render: (status: DomainStatus) => {
              const meta = STATUS_META[status] ?? STATUS_META.pending_check;
              return <Tag color={meta.color}>{meta.text}</Tag>;
            },
          },
          {
            title: "上次检查",
            dataIndex: "last_checked_at",
            width: 170,
            render: (v: string | null) => fmtTime(v),
          },
          {
            title: "操作",
            key: "actions",
            width: 200,
            render: (_: unknown, d) => (
              <Space size={4}>
                <Button size="small" onClick={() => setCheckTarget(d)}>
                  状态检查
                </Button>
                <Popconfirm
                  title="删除这个域名？"
                  description="删除后这个地址将无法访问；DNS 记录可以留着，但不再生效。"
                  okText="删除"
                  cancelText="取消"
                  onConfirm={() => void remove(d.hostname)}
                >
                  <Button size="small" danger>
                    删除
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <AddDomainModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={(domain) => {
          setCheckTarget(domain);
          void load();
        }}
      />

      <CheckModal
        domain={checkTarget}
        onClose={() => setCheckTarget(null)}
        onChanged={handleCheckChanged}
      />
    </Space>
  );
}
