/**
 * 系统设置：邮件、平台对接、实例 ID。
 *
 * 账号安全（密码/2FA/会话）在 `/settings/security`，审计日志在 `/settings/audit`。
 * 页面只做系统配置；技术细节放进默认收起的「说明」，不再铺大段说明文字。
 */
import { useEffect, useState } from "react";
import { Alert, Typography } from "antd";

import { api, type AdminSettings, type Me, type PlatformCredsView } from "../api";
import { SettingsCard, errorText } from "./settings/shared";

export default function Settings({ me }: { me: Me }) {
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .settings()
      .then(setSettings)
      .catch((err) => setError(errorText(err, "无法读取设置")));
  }, []);

  return (
    <div className="stack">
      <div>
        <Typography.Title level={5} style={{ margin: 0 }}>
          系统设置
        </Typography.Title>
        <p className="hint" style={{ margin: "2px 0 0" }}>
          邮件、平台对接与实例信息。
        </p>
      </div>

      {error && <Alert type="error" showIcon message={error} />}

      <MailCard me={me} settings={settings} onSettings={setSettings} />
      <PlatformCard />
      <InstanceCard settings={settings} />
    </div>
  );
}

function MailCard({
  me,
  settings,
  onSettings,
}: {
  me: Me;
  settings: AdminSettings | null;
  onSettings: (value: AdminSettings) => void;
}) {
  const [state, setState] = useState<{ kind: "idle" | "ok" | "error"; text: string }>({
    kind: "idle",
    text: "",
  });

  async function test() {
    setState({ kind: "idle", text: "" });
    try {
      const res = await api.testMail();
      setState({
        kind: "ok",
        text: res.dev ? "开发环境不发信（已打日志）" : "测试邮件已发送，请查收",
      });
    } catch (err) {
      setState({ kind: "error", text: errorText(err, "发送失败") });
    }
  }

  return (
    <SettingsCard
      title="邮件发送"
      status={
        <span className={`tag ${me.mail_ready ? "tag-active" : "tag-draft"}`}>
          {me.mail_ready ? "已配置" : "未配置"}
        </span>
      }
      actions={
        <button type="button" onClick={test} disabled={!me.mail_ready}>
          发送测试邮件
        </button>
      }
      description={
        me.mail_ready
          ? "注册/登录验证码与通知邮件的发送通道。"
          : "未配置：用户无法注册/登录。"
      }
      help={
        me.mail_ready ? undefined : (
          <>
            配置 `EMAIL` 绑定或 `RESEND_API_KEY`，并设置 `EMAIL_FROM`（域名需验证）。
          </>
        )
      }
    >
      {state.kind !== "idle" && (
        <div className={`notice ${state.kind === "ok" ? "ok" : "error"}`}>{state.text}</div>
      )}
      <MailQuota data={settings?.mail ?? null} onSaved={onSettings} />
    </SettingsCard>
  );
}

/**
 * 每日发信配额：摘要常显、表单按需展开。
 * 配额是运维参数，不需要每天看，所以不再默认铺开两个输入框和一段解释。
 */
function MailQuota({
  data,
  onSaved,
}: {
  data: AdminSettings["mail"] | null;
  onSaved: (value: AdminSettings) => void;
}) {
  const [open, setOpen] = useState(false);
  const [quota, setQuota] = useState("");
  const [ratio, setRatio] = useState("");
  const [saving, setSaving] = useState(false);
  const [state, setState] = useState<{ kind: "idle" | "ok" | "error"; text: string }>({
    kind: "idle",
    text: "",
  });

  useEffect(() => {
    if (!data) return;
    setQuota(String(data.daily_quota));
    setRatio(String(data.soft_ratio));
  }, [data]);

  async function save() {
    setSaving(true);
    setState({ kind: "idle", text: "" });
    try {
      const next = await api.saveMailSettings({
        daily_quota: Number(quota) || undefined,
        soft_ratio: Number(ratio) || undefined,
      });
      onSaved(next);
      setState({ kind: "ok", text: "已保存" });
    } catch (err) {
      setState({ kind: "error", text: errorText(err, "保存失败") });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
      <div className="row between">
        <span className="hint">
          {data
            ? `今日已发 ${data.sent_today} / 软上限 ${Math.floor(data.daily_quota * data.soft_ratio)}，剩余 ${data.quota_left}`
            : "配额读取中…"}
        </span>
        {data && (
          <button type="button" className="link" onClick={() => setOpen((v) => !v)}>
            {open ? "收起配额" : "调整配额"}
          </button>
        )}
      </div>

      {open && data && (
        <>
          <div className="row" style={{ gap: 12, alignItems: "flex-end", flexWrap: "wrap", marginTop: 10 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="hint">每日配额</span>
              <input
                value={quota}
                onChange={(e) => setQuota(e.target.value)}
                style={{ width: 120 }}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="hint">软上限比例（0.1–1）</span>
              <input
                value={ratio}
                onChange={(e) => setRatio(e.target.value)}
                style={{ width: 100 }}
              />
            </label>
            <button type="button" onClick={save} disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
          <p className="hint" style={{ marginTop: 8 }}>
            软上限留一部分给验证码；用尽后通知顺延到次日，券和权益不受影响。
          </p>
        </>
      )}

      {state.kind !== "idle" && (
        <div className={`notice ${state.kind === "ok" ? "ok" : "error"}`}>{state.text}</div>
      )}
    </div>
  );
}

function PlatformCard() {
  const [view, setView] = useState<PlatformCredsView | null>(null);
  const [base, setBase] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "test" | "retry">("");
  const [state, setState] = useState<{ kind: "idle" | "ok" | "error"; text: string }>({
    kind: "idle",
    text: "",
  });

  useEffect(() => {
    api
      .platform()
      .then((v) => {
        setView(v);
        setBase(v.base_url);
      })
      .catch(() => setView(null));
  }, []);

  async function save(event?: React.FormEvent) {
    event?.preventDefault();
    setBusy("save");
    setState({ kind: "idle", text: "" });
    try {
      const res = await api.savePlatform({ base_url: base, token: token || undefined });
      setView(res);
      setToken("");
      setState({ kind: "ok", text: "已保存" });
    } catch (err) {
      setState({ kind: "error", text: errorText(err, "保存失败") });
    } finally {
      setBusy("");
    }
  }

  async function test() {
    setBusy("test");
    setState({ kind: "idle", text: "" });
    try {
      const res = await api.testPlatform();
      setView(await api.platform());
      const who = res.tenant ? `已识别租户 #${res.tenant}` : "连通正常";
      const money =
        typeof res.real_balance === "number"
          ? ` · 真实余额 ${(res.real_balance / 100).toFixed(2)} ${res.currency || "CNY"}`
          : "";
      setState({ kind: "ok", text: `${who}${money}` });
    } catch (err) {
      setView(await api.platform().catch(() => null));
      setState({ kind: "error", text: errorText(err, "连接失败") });
    } finally {
      setBusy("");
    }
  }

  async function retry() {
    setBusy("retry");
    setState({ kind: "idle", text: "" });
    try {
      const res = await api.retryProvisioning();
      setState({
        kind: res.failed > 0 ? "error" : "ok",
        text: res.failed
          ? `重试 ${res.retried + res.failed} 单：成功 ${res.retried}，仍失败 ${res.failed}`
          : `重试 ${res.retried} 单，全部成功`,
      });
    } catch (err) {
      setState({ kind: "error", text: errorText(err, "重试失败") });
    } finally {
      setBusy("");
    }
  }

  const configured = Boolean(view?.has_token);

  return (
    <SettingsCard
      title="cf-api 对接"
      status={
        <span className={`tag ${configured ? "tag-active" : "tag-draft"}`}>
          {configured ? "已配置" : "未配置"}
        </span>
      }
      actions={
        <>
          <button type="button" onClick={test} disabled={!configured || busy !== ""}>
            {busy === "test" ? "测试中…" : "测试连接"}
          </button>
          <button type="button" onClick={retry} disabled={!configured || busy !== ""}>
            {busy === "retry" ? "重试中…" : "重试待落账"}
          </button>
        </>
      }
      description="支付成功但权益没落账时，在这里重试。"
      help={
        <>
          Token 加密保存在本租户 D1，换 token 不用重跑部署；明文只在创建时显示一次。
          保存后点「测试连接」：会用 token 调 /account/status，解析出租户 id 和真实余额。
          没有配置时支付仍可成功，但订单会停在「待落账」；AI 配置助手也会暂停。
        </>
      }
    >
      <form onSubmit={save}>
        <div className="field">
          <label htmlFor="cf-api-base">平台基址</label>
          <input
            id="cf-api-base"
            value={base}
            placeholder={view?.effective_base ?? "https://api.clever-vpn.org"}
            onChange={(e) => setBase(e.target.value)}
          />
          <p className="hint">
            留空使用部署配置的 {view?.effective_base ?? "https://api.clever-vpn.org"}。
          </p>
        </div>

        <div className="field">
          <label htmlFor="cf-api-token">
            {configured ? "换一个新 Token（留空不改）" : "租户 API Token"}
          </label>
          <input
            id="cf-api-token"
            type="password"
            autoComplete="off"
            value={token}
            placeholder={configured ? "已保存，不回显" : "cv_api_…"}
            onChange={(e) => setToken(e.target.value)}
          />
          {view && !view.cipher_ready && (
            <p className="hint">
              <strong>未配置 APP_SECRET，无法加密保存 token。</strong>
            </p>
          )}
        </div>

        <div className="actions">
          <button type="submit" className="primary" disabled={busy !== ""}>
            {busy === "save" ? "保存中…" : "保存"}
          </button>
        </div>
      </form>

      {state.kind !== "idle" && (
        <div className={`notice ${state.kind === "ok" ? "ok" : "error"}`}>{state.text}</div>
      )}

      {view?.tenant_id && (
        <p className="hint" style={{ marginTop: 8 }}>
          已识别租户：<strong>#{view.tenant_id}</strong>
          （由 token 的账户状态接口解析；站点 key、AI 记账都用它）
        </p>
      )}

      {(view?.verified_at || view?.last_error) && (
        <p className="hint" style={{ marginTop: 8 }}>
          {view?.verified_at
            ? `最近连通成功：${view.verified_at.replace("T", " ").slice(0, 19)} UTC`
            : `最近失败：${view?.last_error}`}
        </p>
      )}
    </SettingsCard>
  );
}

function InstanceCard({ settings }: { settings: AdminSettings | null }) {
  const [copied, setCopied] = useState(false);
  const id = settings?.crm_id ?? "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用：用户可手动选中 */
    }
  }

  return (
    <SettingsCard
      title="实例 ID"
      description="App 构建时用来核对 CRM。"
      help={
        <>
          填进 App 的 <code>app.json.crm.id</code>。只用于出包前比对，不展示给终端用户，
          也不在运行时做判定。
        </>
      }
    >
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <code style={{ flex: "1 1 320px", overflowWrap: "anywhere" }}>
          {settings ? id : "读取中…"}
        </code>
        <button type="button" onClick={copy} disabled={!id}>
          {copied ? "已复制" : "复制"}
        </button>
      </div>
    </SettingsCard>
  );
}
