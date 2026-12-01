/**
 * 账号安全：密码、两步验证、登录设备。
 *
 * 从设置页拆出来：这些是"人"的安全操作，不是租户的系统配置。
 */
import { useEffect, useState } from "react";
import { Alert, Modal, Typography } from "antd";
import { QRCodeSVG } from "qrcode.react";

import { api, type Me, type SessionInfo } from "../api";
import { navigate } from "../nav";
import { SettingsCard, errorText } from "./settings/shared";

export default function AccountSecurity({
  me,
  onMeChanged,
}: {
  me: Me;
  onMeChanged: (me: Me) => void;
}) {
  return (
    <div className="stack">
      <div>
        <Typography.Title level={5} style={{ margin: 0 }}>
          账号安全
        </Typography.Title>
        <p className="hint" style={{ margin: "2px 0 0" }}>
          {me.email}
        </p>
      </div>
      <PasswordCard mailReady={me.mail_ready} />
      <TotpCard me={me} onMeChanged={onMeChanged} />
      <SessionsSummary />
    </div>
  );
}

function PasswordCard({ mailReady }: { mailReady: boolean }) {
  const [mode, setMode] = useState<"password" | "email">("password");
  const [current, setCurrent] = useState("");
  const [code, setCode] = useState("");
  const [next, setNext] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [state, setState] = useState<{ kind: "idle" | "ok" | "error"; text: string }>({
    kind: "idle",
    text: "",
  });

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function sendCode() {
    setState({ kind: "idle", text: "" });
    try {
      const res = await api.sendPasswordCode();
      setCooldown(res.cooldown ?? 60);
      setState(
        res.code
          ? { kind: "ok", text: `开发环境验证码：${res.code}（已自动填入）` }
          : { kind: "ok", text: "验证码已发送到你的邮箱" },
      );
      if (res.code) setCode(res.code);
    } catch (err) {
      setState({ kind: "error", text: errorText(err, "发送失败") });
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setState({ kind: "idle", text: "" });
    try {
      if (mode === "password") await api.changePassword(current, next);
      else await api.changePasswordWithCode(code, next);
      setCurrent("");
      setCode("");
      setNext("");
      setState({ kind: "ok", text: "密码已更新，其它设备已退出登录" });
    } catch (err) {
      setState({ kind: "error", text: errorText(err, "修改失败") });
    }
  }

  return (
    <SettingsCard title="修改密码" description="修改后其它设备会退出登录。">
      <form onSubmit={submit}>
        {mailReady ? (
          <div className="actions" style={{ marginBottom: 12 }}>
            <button
              type="button"
              className={mode === "password" ? "primary" : undefined}
              onClick={() => setMode("password")}
            >
              用当前密码
            </button>
            <button
              type="button"
              className={mode === "email" ? "primary" : undefined}
              onClick={() => setMode("email")}
            >
              用邮箱验证码
            </button>
          </div>
        ) : (
          <p className="hint" style={{ marginBottom: 12 }}>
            未配置邮件：只能用当前密码修改。
          </p>
        )}

        {mode === "password" ? (
          <div className="field">
            <label htmlFor="current">当前密码</label>
            <input
              id="current"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              required
            />
          </div>
        ) : (
          <div className="field">
            <label htmlFor="code">邮箱验证码</label>
            <div className="actions">
              <input
                id="code"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
              />
              <button type="button" onClick={sendCode} disabled={cooldown > 0}>
                {cooldown > 0 ? `${cooldown}s` : "发送验证码"}
              </button>
            </div>
          </div>
        )}

        <div className="field">
          <label htmlFor="next">新密码（至少 12 位）</label>
          <input
            id="next"
            type="password"
            autoComplete="new-password"
            minLength={12}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            required
          />
        </div>

        {state.kind !== "idle" && (
          <div className={`notice ${state.kind === "ok" ? "ok" : "error"}`}>{state.text}</div>
        )}

        <div className="actions" style={{ marginTop: 12 }}>
          <button className="primary" type="submit">
            保存
          </button>
        </div>
      </form>
    </SettingsCard>
  );
}

function TotpCard({
  me,
  onMeChanged,
}: {
  me: Me;
  onMeChanged: (me: Me) => void;
}) {
  const [enrolling, setEnrolling] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [disableOpen, setDisableOpen] = useState(false);
  const [disableCode, setDisableCode] = useState("");
  const [disabling, setDisabling] = useState(false);
  const [disableError, setDisableError] = useState("");

  async function enroll() {
    setError("");
    setCopied(false);
    try {
      setEnrolling(await api.enrollTotp());
    } catch (err) {
      setError(errorText(err, "无法开始绑定"));
    }
  }

  async function activate(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      await api.activateTotp(code);
      setEnrolling(null);
      setCode("");
      onMeChanged(await api.me());
    } catch (err) {
      setError(errorText(err, "验证码不正确"));
    }
  }

  async function copySecret() {
    if (!enrolling) return;
    try {
      await navigator.clipboard.writeText(enrolling.secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用：用户可手动选中 */
    }
  }

  function openDisable() {
    setDisableError("");
    setPassword("");
    setDisableCode("");
    setDisableOpen(true);
  }

  function closeDisable() {
    if (disabling) return;
    setDisableOpen(false);
    setPassword("");
    setDisableCode("");
    setDisableError("");
  }

  async function disable() {
    setDisableError("");
    if (!password) {
      setDisableError("请输入当前密码");
      return;
    }
    if (!/^\d{6}$/.test(disableCode.replace(/\s/g, ""))) {
      setDisableError("请输入验证器 App 里的 6 位验证码");
      return;
    }
    setDisabling(true);
    try {
      await api.disableTotp(password, disableCode.replace(/\s/g, ""));
      setPassword("");
      setDisableCode("");
      setDisableOpen(false);
      onMeChanged(await api.me());
    } catch (err) {
      setDisableError(errorText(err, "关闭失败，请检查密码和验证码"));
    } finally {
      setDisabling(false);
    }
  }

  return (
    <SettingsCard
      title="两步验证"
      status={
        <span className={`tag ${me.totp_enabled ? "tag-active" : "tag-draft"}`}>
          {me.totp_enabled ? "已开启" : "未开启"}
        </span>
      }
      description={
        me.totp_enabled
          ? "已开启。关闭时需要验证当前密码和验证器验证码。"
          : "用验证器 App 扫码或手动输入密钥。"
      }
    >
      {error && <div className="notice error">{error}</div>}

      {me.totp_enabled ? (
        <>
          <div className="actions" style={{ marginTop: 12 }}>
            <button type="button" onClick={openDisable}>
              关闭两步验证
            </button>
          </div>

          <Modal
            open={disableOpen}
            title="关闭两步验证？"
            footer={null}
            onCancel={closeDisable}
            maskClosable={!disabling}
            closable={!disabling}
          >
            <p className="hint" style={{ marginTop: 0 }}>
              关闭后登录只验证密码，账号安全性会降低。
            </p>
            <div className="field">
              <label htmlFor="totp-disable-password">当前密码</label>
              <input
                id="totp-disable-password"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={disabling}
              />
            </div>
            <div className="field">
              <label htmlFor="totp-disable-code">验证器 App 的 6 位验证码</label>
              <input
                id="totp-disable-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value)}
                disabled={disabling}
              />
            </div>
            <p className="hint" style={{ marginTop: 8 }}>
              无法使用验证器？请让部署者在 D1 中重置 2FA（见部署文档）。
            </p>
            {disableError && <div className="notice error">{disableError}</div>}
            <div className="actions" style={{ justifyContent: "flex-end", marginTop: 16 }}>
              <button type="button" onClick={closeDisable} disabled={disabling}>
                取消
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => void disable()}
                disabled={disabling}
              >
                {disabling ? "关闭中…" : "关闭两步验证"}
              </button>
            </div>
          </Modal>
        </>
      ) : enrolling ? (
        <form onSubmit={activate} style={{ marginTop: 12 }}>
          <div
            className="row"
            style={{ gap: 16, alignItems: "flex-start", flexWrap: "wrap", marginBottom: 14 }}
          >
            <div
              style={{
                padding: 8,
                background: "#fff",
                border: "1px solid var(--border)",
                borderRadius: "var(--r-sm)",
                lineHeight: 0,
              }}
            >
              <QRCodeSVG
                value={enrolling.uri}
                size={176}
                level="M"
                marginSize={2}
                bgColor="#ffffff"
                fgColor="#111827"
                title="两步验证二维码"
              />
            </div>
            <div style={{ flex: "1 1 240px", minWidth: 0 }}>
              <p className="hint" style={{ margin: "0 0 8px" }}>
                用 Google Authenticator / 1Password 等应用扫码。
              </p>
              <div className="field" style={{ margin: 0 }}>
                <label>无法扫码？复制密钥手动添加</label>
                <div className="row" style={{ gap: 8, alignItems: "center" }}>
                  <code style={{ flex: 1, overflowWrap: "anywhere" }}>
                    {enrolling.secret}
                  </code>
                  <button type="button" onClick={() => void copySecret()}>
                    {copied ? "已复制" : "复制"}
                  </button>
                </div>
              </div>
            </div>
          </div>
          <div className="field">
            <label htmlFor="totp-code">应用里的 6 位验证码</label>
            <input
              id="totp-code"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
            />
          </div>
          <div className="actions" style={{ marginTop: 12 }}>
            <button className="primary" type="submit">
              启用
            </button>
            <button
              type="button"
              onClick={() => {
                setEnrolling(null);
                setCode("");
                setError("");
              }}
            >
              取消
            </button>
          </div>
        </form>
      ) : (
        <div className="actions" style={{ marginTop: 12 }}>
          <button type="button" onClick={() => void enroll()}>
            开始绑定
          </button>
        </div>
      )}
    </SettingsCard>
  );
}

function SessionsSummary() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setLoading(true);
    api
      .sessions()
      .then((res) => setSessions(res.sessions))
      .catch((err) => setError(errorText(err, "无法加载会话")))
      .finally(() => setLoading(false));
  }, []);

  const current = sessions.find((session) => session.current);
  const others = Math.max(0, sessions.length - (current ? 1 : 0));

  return (
    <SettingsCard
      title="登录设备"
      status={<span className="tag tag-dim">{loading ? "…" : `${sessions.length} 个`}</span>}
      actions={
        <button
          type="button"
          onClick={() => navigate("/settings/security/devices")}
        >
          管理登录设备
        </button>
      }
      description="当前浏览器和最近登录的设备。"
    >
      {error && <Alert type="error" showIcon message={error} />}
      {current ? (
        <div className="row between" style={{ alignItems: "flex-start", gap: 16 }}>
          <div>
            <div className="row" style={{ gap: 6 }}>
              <code>{current.sid}</code>
              <span className="tag tag-active">当前</span>
            </div>
            <div className="hint" style={{ marginTop: 4 }}>
              {current.ip ?? "—"} · {new Date(current.last_used_at).toLocaleString()}
            </div>
          </div>
          <span className="hint">
            {others > 0 ? `还有 ${others} 台其它设备` : "没有其它设备"}
          </span>
        </div>
      ) : (
        <div className="empty">{loading ? "加载中…" : "暂无数据"}</div>
      )}
    </SettingsCard>
  );
}
