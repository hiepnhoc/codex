import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn() } }));

import { ago, dayBucket } from "../src/components/Sessions";

/** Seconds since the epoch, as the server stamps a session. */
const seconds = (iso: string) => Date.parse(iso) / 1000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the test clock", () => {
  it("runs in the time zone vitest.config.ts sets (UTC+7, no daylight saving)", () => {
    // `dayBucket` cuts days at local midnight; the times below are written for this zone.
    expect(new Date(2026, 0, 15).getTimezoneOffset()).toBe(-420);
    expect(new Date(2026, 6, 15).getTimezoneOffset()).toBe(-420);
  });
});

describe("ago", () => {
  const NOW = "2026-12-10T08:00:00Z";
  const before = (s: number) => seconds(NOW) - s;
  beforeEach(() => {
    vi.setSystemTime(new Date(NOW));
  });

  it("says now for the last minute", () => {
    expect(ago(before(0))).toBe("now");
    expect(ago(before(59))).toBe("now");
  });

  it("counts whole minutes from one minute to just under an hour", () => {
    expect(ago(before(60))).toBe("1m");
    expect(ago(before(119))).toBe("1m");
    expect(ago(before(3599))).toBe("59m");
  });

  it("counts whole hours from one hour to just under a day", () => {
    expect(ago(before(3600))).toBe("1h");
    expect(ago(before(86_399))).toBe("23h");
  });

  it("counts whole days from one day on", () => {
    expect(ago(before(86_400))).toBe("1d");
    expect(ago(before(45 * 86_400 + 5))).toBe("45d");
  });

  it("says now for a time in the future, as when the server's clock is ahead", () => {
    expect(ago(before(-300))).toBe("now");
  });

  it("follows the clock", () => {
    const stamp = before(0);
    vi.advanceTimersByTime(5 * 60_000);
    expect(ago(stamp)).toBe("5m");
  });
});

describe("dayBucket", () => {
  // 01:30 at night, local time: the local day began 90 minutes ago, the UTC day 18.5 hours ago.
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-03-10T01:30:00+07:00"));
  });

  it("is Today from local midnight on, and for a time ahead of the clock", () => {
    expect(dayBucket(seconds("2026-03-10T00:00:00+07:00"))).toBe("Today");
    expect(dayBucket(seconds("2026-03-10T01:29:59+07:00"))).toBe("Today");
    expect(dayBucket(seconds("2026-03-10T09:00:00+07:00"))).toBe("Today");
  });

  it("is Yesterday one second before local midnight, though that is the same day in UTC", () => {
    expect(dayBucket(seconds("2026-03-09T23:59:59+07:00"))).toBe("Yesterday");
    expect(dayBucket(seconds("2026-03-09T18:00:00Z"))).toBe("Today");
    expect(dayBucket(seconds("2026-03-09T16:59:59Z"))).toBe("Yesterday");
  });

  it("is Yesterday back to the midnight before", () => {
    expect(dayBucket(seconds("2026-03-09T00:00:00+07:00"))).toBe("Yesterday");
  });

  it("is Previous 7 days from there back to seven local midnights ago", () => {
    expect(dayBucket(seconds("2026-03-08T23:59:59+07:00"))).toBe("Previous 7 days");
    expect(dayBucket(seconds("2026-03-03T00:00:00+07:00"))).toBe("Previous 7 days");
  });

  it("is Older before that", () => {
    expect(dayBucket(seconds("2026-03-02T23:59:59+07:00"))).toBe("Older");
    expect(dayBucket(seconds("2025-12-31T12:00:00+07:00"))).toBe("Older");
    expect(dayBucket(0)).toBe("Older");
  });

  it("moves a session from Today to Yesterday when the clock passes midnight", () => {
    const stamp = seconds("2026-03-10T01:00:00+07:00");
    expect(dayBucket(stamp)).toBe("Today");
    vi.setSystemTime(new Date("2026-03-11T00:00:00+07:00"));
    expect(dayBucket(stamp)).toBe("Yesterday");
  });
});
