/**
 * 概览统计窗口：**按浏览器本地时区**取当天 00:00 → 次日 00:00。
 *
 * 这里只测纯函数；「服务端按窗口聚合」由 `test/workers/overview.test.ts` 覆盖。
 */
import { describe, expect, it } from "vitest";

import { localTodayWindow } from "../../web/src/overview-window";

describe("localTodayWindow", () => {
  it("返回本机当天 00:00 与次日 00:00", () => {
    const now = new Date(2026, 10, 29, 15, 30);
    const { since, until } = localTodayWindow(now);

    const start = new Date(since);
    const end = new Date(until);
    expect([start.getFullYear(), start.getMonth(), start.getDate()]).toEqual([2026, 10, 29]);
    expect([start.getHours(), start.getMinutes(), start.getSeconds()]).toEqual([0, 0, 0]);
    expect([end.getFullYear(), end.getMonth(), end.getDate()]).toEqual([2026, 10, 30]);
    expect([end.getHours(), end.getMinutes()]).toEqual([0, 0]);

    expect(start.getTime()).toBeLessThanOrEqual(now.getTime());
    expect(now.getTime()).toBeLessThan(end.getTime());
  });

  it("跨年时次日落在下一年 1 月 1 日", () => {
    const { until } = localTodayWindow(new Date(2026, 11, 31, 23, 59));
    const end = new Date(until);
    expect([end.getFullYear(), end.getMonth(), end.getDate()]).toEqual([2027, 0, 1]);
  });
});
