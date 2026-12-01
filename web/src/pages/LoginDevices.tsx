/**
 * 登录设备：账号安全页摘要的详情页。
 *
 * 不进侧栏；入口只有一个：账号安全 → 管理登录设备。这样安全页保持短，
 * 高风险操作（踢出/全部退出）也和改密、2FA 分开。
 */
import { useEffect, useState } from "react";
import { Alert, Modal, Table, Typography } from "antd";

import { api, type SessionInfo } from "../api";
import { navigate } from "../nav";
import { SettingsCard, errorText } from "./settings/shared";

export default function LoginDevices() {
  return (
    <div className="stack">
      <div className="row between" style={{ alignItems: "flex-start" }}>
        <div>
          <Typography.Title level={5} style={{ margin: 0 }}>
            登录设备
          </Typography.Title>
          <p className="hint" style={{ margin: "2px 0 0" }}>
            当前浏览器和最近登录的设备。
          </p>
        </div>
        <button type="button" className="link" onClick={() => navigate("/settings/security")}>
          返回账号安全
        </button>
      </div>
      <SessionsTable />
    </div>
  );
}

function SessionsTable() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function refresh() {
    setLoading(true);
    try {
      const res = await api.sessions();
      setSessions(res.sessions);
      setError("");
    } catch (err) {
      setError(errorText(err, "无法加载会话"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function revoke(sid: string) {
    setBusy(true);
    try {
      await api.revokeSession(sid);
      await refresh();
    } catch (err) {
      setError(errorText(err, "踢出失败"));
    } finally {
      setBusy(false);
    }
  }

  const others = sessions.filter((session) => !session.current);

  function revokeOthers() {
    Modal.confirm({
      title: "退出其它设备？",
      content: "除当前浏览器外的登录会话都会失效。",
      okText: "全部退出",
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: async () => {
        setBusy(true);
        try {
          const results = await Promise.allSettled(
            others.map((session) => api.revokeSession(session.sid)),
          );
          if (results.some((result) => result.status === "rejected")) {
            setError("部分设备退出失败，请重试");
          }
          await refresh();
        } catch (err) {
          setError(errorText(err, "退出失败"));
        } finally {
          setBusy(false);
        }
      },
    });
  }

  return (
    <SettingsCard
      title="全部设备"
      status={<span className="tag tag-dim">{sessions.length} 个</span>}
      actions={
        <>
          <button type="button" onClick={() => void refresh()} disabled={loading || busy}>
            {loading ? "刷新中…" : "刷新"}
          </button>
          {others.length > 0 && (
            <button type="button" className="danger" onClick={revokeOthers} disabled={busy}>
              退出其它设备
            </button>
          )}
        </>
      }
      description="当前浏览器不会被踢出。"
    >
      {error && <Alert type="error" showIcon message={error} />}
      <Table<SessionInfo>
        rowKey="sid"
        size="small"
        dataSource={sessions}
        loading={loading}
        pagination={{ pageSize: 8, hideOnSinglePage: true }}
        columns={[
          {
            title: "会话",
            dataIndex: "sid",
            width: 160,
            render: (sid: string, session) => (
              <span className="row" style={{ gap: 6 }}>
                <code>{sid}</code>
                {session.current ? <span className="tag tag-active">当前</span> : null}
              </span>
            ),
          },
          {
            title: "最近活跃",
            dataIndex: "last_used_at",
            width: 170,
            render: (value: string) => new Date(value).toLocaleString(),
          },
          {
            title: "IP",
            dataIndex: "ip",
            width: 120,
            render: (value: string | null) => value ?? "—",
          },
          {
            title: "客户端",
            dataIndex: "user_agent",
            ellipsis: true,
            render: (value: string | null) => value ?? "—",
          },
          {
            title: "",
            key: "actions",
            width: 80,
            render: (_, session) =>
              session.current ? null : (
                <button
                  type="button"
                  className="danger"
                  onClick={() => void revoke(session.sid)}
                  disabled={busy}
                >
                  踢出
                </button>
              ),
          },
        ]}
        locale={{ emptyText: loading ? "加载中…" : "暂无数据" }}
      />
    </SettingsCard>
  );
}
