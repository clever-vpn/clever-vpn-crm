/**
 * 营销报表的时间窗。
 *
 * 与概览一样由前端按浏览器本地时区算好，服务端只认 ISO：
 *   - 近 7 / 近 30 天：包含今天，从本地当天 00:00 往前 days-1 天；
 *   - 全部：从 epoch 开始；
 *   - until 固定为现在，避免把未来订单算进来。
 */
export type ReportRange = "7" | "30" | "all";

export interface ReportWindow {
  since: string;
  until: string;
}

export function reportWindow(range: ReportRange, now: Date = new Date()): ReportWindow {
  if (range === "all") {
    return { since: new Date(0).toISOString(), until: now.toISOString() };
  }
  const days = range === "7" ? 7 : 30;
  const since = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - (days - 1),
    0,
    0,
    0,
    0,
  );
  return { since: since.toISOString(), until: now.toISOString() };
}
