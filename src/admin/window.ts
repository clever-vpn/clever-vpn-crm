/**
 * 管理后台统计窗口：`since` / `until` 是 ISO-8601。
 *
 * 返回 `null` = 参数非法。归一化成 `toISOString()` 再和库里的 `Z` 字符串比较 ——
 * 直接拿带 `+08:00` 偏移的原文去比字典序会错。
 *
 * `defaultSince` 由调用方决定：概览是 UTC 当天，营销报表是近 30 天。
 * 前端负责按浏览器本地时区算出窗口，服务端不猜时区。
 */
export function parseWindow(
  url: URL,
  now: Date,
  defaultSince: Date,
): { since: string; until: string } | null {
  const rawSince = url.searchParams.get("since");
  const rawUntil = url.searchParams.get("until");

  const since = rawSince ? new Date(rawSince) : defaultSince;
  const until = rawUntil ? new Date(rawUntil) : now;

  if (
    !Number.isFinite(since.getTime()) ||
    !Number.isFinite(until.getTime()) ||
    until.getTime() < since.getTime()
  ) {
    return null;
  }
  return { since: since.toISOString(), until: until.toISOString() };
}
