/**
 * 设置类页面共用的卡片外壳。
 *
 * 目标：标题/状态/动作一行看全；说明只留一句；技术细节进默认收起的「说明」，
 * 不再把设置页写成说明书。
 */
import type { ReactNode } from "react";

import { ApiError } from "../../api";

export const errorText = (err: unknown, fallback: string): string =>
  err instanceof ApiError && err.message && err.message !== err.code
    ? err.message
    : fallback;

export function SettingsCard({
  title,
  status,
  actions,
  description,
  help,
  children,
}: {
  title: string;
  status?: ReactNode;
  actions?: ReactNode;
  description?: string;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card">
      <div className="card-head">
        <div className="left">
          <h3>{title}</h3>
          {status}
        </div>
        {actions ? <div className="actions">{actions}</div> : null}
      </div>
      {description ? (
        <p className="hint" style={{ margin: "2px 0 12px" }}>
          {description}
        </p>
      ) : null}
      {help ? (
        <details style={{ marginBottom: 12 }}>
          <summary className="hint" style={{ cursor: "pointer" }}>
            说明
          </summary>
          <div className="hint" style={{ marginTop: 6, lineHeight: 1.7 }}>
            {help}
          </div>
        </details>
      ) : null}
      {children}
    </section>
  );
}
