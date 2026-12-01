/**
 * 邀请效果：已邀请 / 已首单 / 推荐礼包 + 最近邀请记录。
 *
 * 邀请的日常运营在这里：不是发码，而是看"谁邀了谁、有没有首单、推荐礼包领没领"。
 */
import { useCallback, useEffect, useState } from "react";

import { Alert, Skeleton } from "antd";

import { api, ApiError } from "../../api";
import { referralRewardText } from "./promotion-form";

import type { ReferralEffectRow, ReferralEffectStats } from "../../promotion-types";

const day = (iso: string | null): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const giftState = (state: string | null): string => {
  if (state === "claimed") return "已领取";
  if (state === "claiming") return "发放中";
  if (state === "pending") return "待领取";
  return "—";
};

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: "var(--r-sm)",
        padding: "10px 12px",
      }}
    >
      <div style={{ fontSize: 12, color: "var(--text-dim)" }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 600, marginTop: 2 }}>{value}</div>
    </div>
  );
}

export default function PromotionReferrals({ promotionId }: { promotionId: number }) {
  const [stats, setStats] = useState<ReferralEffectStats | null>(null);
  const [rows, setRows] = useState<ReferralEffectRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.promotionReferrals(promotionId);
      setStats(result.stats);
      setRows(result.rows);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message || e.code : e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [promotionId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (loading) {
    return (
      <div className="card">
        <Skeleton active paragraph={{ rows: 5 }} />
      </div>
    );
  }

  return (
    <div className="stack">
      {error && <Alert type="error" showIcon message={error} />}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>邀请效果</h3>
        <p className="hint" style={{ marginTop: 0 }}>
          被邀请人首单自动参与最优优惠（和普通券取最优）；首单支付成功后，邀请人拿一份推荐礼包，在「我的礼包」里自己领。
        </p>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
            gap: 10,
          }}
        >
          <Stat label="已邀请" value={stats?.bound ?? 0} />
          <Stat label="已首单" value={stats?.first_paid ?? 0} />
          <Stat label="推荐礼包待领" value={stats?.gifts_pending ?? 0} />
          <Stat label="推荐礼包已领" value={stats?.gifts_claimed ?? 0} />
          <Stat
            label="已领礼包权益"
            value={`${stats?.gift_days ?? 0} 天 · ${stats?.gift_gb ?? 0} GB`}
          />
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>最近邀请</h3>
        {rows.length === 0 ? (
          <p className="hint">还没有人通过邀请码绑定。</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>被邀请人</th>
                  <th>邀请人</th>
                  <th>绑定时间</th>
                  <th>首单时间</th>
                  <th>推荐礼包</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="wrap">{row.referee_email}</td>
                    <td className="wrap">{row.referrer_email}</td>
                    <td>{day(row.created_at)}</td>
                    <td>{day(row.rewarded_at)}</td>
                    <td>
                      {giftState(row.gift_state)}
                      {row.gift_state === "claimed" && row.claimed_at
                        ? `（${row.claimed_at.slice(0, 10)}）`
                        : ""}
                      {row.gift_type && row.gift_value !== null
                        ? ` · ${referralRewardText(row.gift_type, row.gift_value)}`
                        : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
