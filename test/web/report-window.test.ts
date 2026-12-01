/**
 * 营销报表时间窗（纯函数）。
 *
 * 服务端只认 ISO；这里钉住"近 7/30 天从本地当天 00:00 起算"、
 * "全部从 epoch 起"、"until = now"，避免 UTC 日界把今天算丢。
 */
import { describe, expect, it } from "vitest";

import { reportWindow } from "../../web/src/report-window";

const localDay = (date: Date) => [date.getFullYear(), date.getMonth(), date.getDate()];

describe("reportWindow", () => {
  const now = new Date(2026, 11, 1, 9, 30);

  it("近 7 天：包含今天，从 6 天前的本地 00:00 起", () => {
    const { since, until } = reportWindow("7", now);
    const start = new Date(since);
    expect(localDay(start)).toEqual([2026, 10, 25]);
    expect([start.getHours(), start.getMinutes(), start.getSeconds()]).toEqual([0, 0, 0]);
    expect(new Date(until).getTime()).toBe(now.getTime());
  });

  it("近 30 天：从 29 天前的本地 00:00 起", () => {
    const { since } = reportWindow("30", now);
    expect(localDay(new Date(since))).toEqual([2026, 10, 2]);
  });

  it("全部：从 epoch 起", () => {
    const { since, until } = reportWindow("all", now);
    expect(since).toBe(new Date(0).toISOString());
    expect(until).toBe(now.toISOString());
  });

  it("跨年时 7 天窗回落到上一年", () => {
    const { since } = reportWindow("7", new Date(2027, 0, 2, 8, 0));
    expect(localDay(new Date(since))).toEqual([2026, 11, 27]);
  });
});
