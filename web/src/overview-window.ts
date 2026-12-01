/**
 * 「今日」的统计窗口。
 *
 * 服务端只认 ISO 时间、不猜时区；这里按**浏览器本地时区**算出当天 00:00 与次日 00:00，
 * 让运营在概览页看到的「今日」就是自己的今天（而不是 UTC 日）。
 * 用本地 `Date` 构造器而不是加 86400000ms：夏令时切换日不会错位。
 */
export interface TodayWindow {
  since: string;
  until: string;
}

export function localTodayWindow(now: Date = new Date()): TodayWindow {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  return {
    since: new Date(year, month, day).toISOString(),
    until: new Date(year, month, day + 1).toISOString(),
  };
}
