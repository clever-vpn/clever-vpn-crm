import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Popconfirm,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
  message,
} from "antd";

import { api, ApiError, type SiteRelease, type SiteStateView } from "../api";

/**
 * 网站：一屏一件事。
 *
 * **站点编辑与发布都在设计器里**：后台只展示线上版本、历史版本和回滚。
 * 设置不再是"后台另一个表单"——它随草稿走，发布一次产生一个版本（契约
 * `site-studio.md` §1 / §5）。
 *
 * 三条刻意的取舍（评审时别改回去）：
 *
 *  1. **发布只有一个入口**：设计器。后台留一个「打开设计器」；两个同权重按钮，
 *     零技术租户不知道该点哪个。
 *  2. **失败说人话**：闸门返回的 `issues[]` 逐条列出来，不把错误码丢给用户。
 *  3. **版本 = 完整快照**：模板 + 设置 + 输出；回滚只是把指针切回那一版，
 *     不重新渲染，所以"回滚到这一版"看到的就是当时那一版。
 */
const fmtBytes = (n: number): string =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1024 / 1024).toFixed(1)} MB`;

const fmtTime = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : `${d.toLocaleDateString()} ${d.toLocaleTimeString().slice(0, 5)}`;
};

export default function Site() {
  const [state, setState] = useState<SiteStateView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await api.site());
    } catch (e) {
      message.error(e instanceof ApiError ? e.message : "读不到站点状态");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 进设计器：先换一张一次性票据，再整页跳过去。
   *
   * `url` 由 CRM 后端拼（studio 的 origin 只从服务端配置来，契约
   * `studio-identity.md` §2.1）；票据在 URL 的 `#` 片段里，**不会发给任何服务端**，
   * 由 studio 页面自己用一次就作废。
   */
  async function openStudio() {
    setBusy(true);
    try {
      const { url } = await api.studioTicket();
      window.location.assign(url);
    } catch (e) {
      const msg =
        e instanceof ApiError && e.body?.error === "studio_not_configured"
          ? "设计器还没启用：先在部署里配 STUDIO_SITE_URL（studio 的地址）。"
          : e instanceof ApiError
            ? e.message
            : "打不开设计器";
      message.error(msg);
      setBusy(false);
    }
  }

  async function rollback(version: number) {
    try {
      await api.siteRollback(version);
      message.success(`已回滚到第 ${version} 版`);
      await load();
    } catch (e) {
      message.error(e instanceof ApiError ? e.message : "回滚失败");
    }
  }

  const active = state?.active ?? null;
  const releases = state?.releases ?? [];
  const published = releases.find((v) => v.seq === active) ?? null;
  const live = state?.live ?? null;
  /** 模板从哪来：`release:vN` = 设计器发布的那一版；`default` = 还没发布过 */
  const templateFrom = state?.templateFrom ?? "";

  const columns = [
    {
      title: "版本",
      dataIndex: "seq",
      render: (seq: number) =>
        seq === active ? (
          <Space>
            <Tag color="green">线上</Tag>
            <span>第 {seq} 版</span>
          </Space>
        ) : (
          <span>第 {seq} 版</span>
        ),
    },
    {
      title: "发布内容",
      key: "content",
      render: (_: unknown, row: SiteRelease) =>
        `${row.files} 个文件 / ${fmtBytes(row.bytes)}`,
    },
    {
      title: "发布时间",
      dataIndex: "created_at",
      render: (iso: string) => fmtTime(iso),
    },
    {
      title: "操作",
      key: "op",
      render: (_: unknown, row: SiteRelease) =>
        row.seq === active ? (
          <Typography.Text type="secondary">正在服务</Typography.Text>
        ) : (
          <Popconfirm
            title={`把线上切回第 ${row.seq} 版？`}
            description="立即生效；切回的是那一版的完整快照（模板 + 设置 + 输出），不会重新渲染。"
            okText="切回这一版"
            cancelText="取消"
            onConfirm={() => rollback(row.seq)}
          >
            <Button size="small">回滚到这一版</Button>
          </Popconfirm>
        ),
    },
  ];

  return (
    <Space direction="vertical" size="large" style={{ width: "100%" }}>
      <Card
        title="改内容"
        extra={
          <Button type="primary" loading={busy} onClick={openStudio}>
            打开设计器
          </Button>
        }
      >
        <Typography.Paragraph style={{ marginBottom: 8 }}>
          文案、配色、页面结构、站点设置都在设计器里改，边改边看。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          设置和页面一起保存到草稿；点设计器里的「发布」才会上线，一版 = 模板 + 设置 + 输出。
        </Typography.Paragraph>
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={24} md={12}>
          <Card>
            <Statistic
              title="线上版本"
              value={active === null ? "尚未发布" : `第 ${active} 版`}
              loading={loading}
            />
            <Typography.Paragraph
              type="secondary"
              style={{ marginTop: 12, marginBottom: 0 }}
            >
              {published
                ? `设计发布于 ${fmtTime(published.created_at)}。这一版是完整快照。`
                : "还没有发布过：新站点要先在设计器里发布一版。"}
            </Typography.Paragraph>
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card>
            <Statistic
              title="历史版本"
              value={releases.length}
              loading={loading}
              suffix="个"
            />
            <Typography.Paragraph
              type="secondary"
              style={{ marginTop: 12, marginBottom: 0 }}
            >
              回滚 = 把指针切回那一版的输出，不重建、不重新渲染，秒级生效。
            </Typography.Paragraph>
          </Card>
        </Col>
      </Row>

      {active === null && !loading && (
        <Alert
          type="info"
          showIcon
          message="还没有站点：先在设计器里发布第一版"
          description="后台只负责展示线上版本、历史和回滚。点右上角「打开设计器」改一版并发布，之后这里才有东西可看。"
        />
      )}

      <Card title="线上">
        <Descriptions column={1} size="small">
          <Descriptions.Item label="内容来源">
            {templateFrom === "default"
              ? "默认模板（还没在设计器里发布过）"
              : templateFrom
                ? `设计器发布的第 ${templateFrom.replace("release:v", "")} 版`
                : "—"}
          </Descriptions.Item>
          <Descriptions.Item label="线上输出">
            {live ? `渲染于 ${fmtTime(live.renderedAt)}` : "还没有输出"}
          </Descriptions.Item>
          <Descriptions.Item label="生效时间">
            切指针后约 5 秒（site-serve 有 5 秒指针缓存）
          </Descriptions.Item>
          <Descriptions.Item label="发布失败会怎样">
            什么都不变：输出没写完就不会切指针，线上仍是上一版。
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Card title="版本记录">
        <Table
          rowKey="seq"
          size="small"
          loading={loading}
          dataSource={releases}
          columns={columns}
          pagination={false}
          locale={{ emptyText: "还没有发布过" }}
        />
      </Card>
    </Space>
  );
}
