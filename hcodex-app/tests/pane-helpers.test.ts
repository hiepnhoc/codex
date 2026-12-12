import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn() } }));

import { search } from "../src/components/FileTree";
import { amount, percent, providerName, span, until } from "../src/components/FuseboxAccounts";
import { parse as parseNumber } from "../src/components/FuseboxSettings";
import { clamp } from "../src/components/Resizer";
import { SETTING_GROUPS, type SettingDef } from "../src/lib/fusebox";

describe("search (file explorer)", () => {
  const PATHS = ["src/components/store-view.tsx", "src/lib/store.ts", "store/index.ts", "docs/restore.md", "README.md"];

  it("finds nothing for an empty or blank query", () => {
    expect(search(PATHS, "")).toEqual([]);
    expect(search(PATHS, "   ")).toEqual([]);
  });

  it("finds nothing when no path matches", () => {
    expect(search(PATHS, "zebra")).toEqual([]);
    expect(search([], "store")).toEqual([]);
  });

  it("ranks a file whose name starts with the query first, then names that contain it, then folders", () => {
    expect(search(PATHS, "store")).toEqual(["src/lib/store.ts", "src/components/store-view.tsx", "docs/restore.md", "store/index.ts"]);
  });

  it("puts the shorter path first among equals, then the alphabetical one", () => {
    expect(search(["b/long/name/util.ts", "b/util.ts", "a/util.ts"], "util")).toEqual(["a/util.ts", "b/util.ts", "b/long/name/util.ts"]);
  });

  it("ignores the letter case of the query and of the paths, and returns paths as they are", () => {
    expect(search(PATHS, "READ")).toEqual(["README.md"]);
    expect(search(PATHS, "readme")).toEqual(["README.md"]);
  });

  it("wants every word of the query somewhere in the path, in any order", () => {
    expect(search(PATHS, "lib store")).toEqual(["src/lib/store.ts"]);
    expect(search(PATHS, "store lib")).toEqual(["src/lib/store.ts"]);
    expect(search(PATHS, "store zebra")).toEqual([]);
  });

  it("finds a file by part of its folder path", () => {
    expect(search(PATHS, "components/st")).toEqual(["src/components/store-view.tsx"]);
  });

  it("returns at most 80 paths, the best ones", () => {
    const many = Array.from({ length: 200 }, (_, i) => `deep/item/file${String(i).padStart(3, "0")}.ts`);
    const found = search([...many, "item.ts"], "item");
    expect(found).toHaveLength(80);
    expect(found[0]).toBe("item.ts");
  });
});

describe("clamp (panel widths)", () => {
  it("returns a value inside the range as it is, the ends included", () => {
    expect(clamp(300, 200, 600)).toBe(300);
    expect(clamp(200, 200, 600)).toBe(200);
    expect(clamp(600, 200, 600)).toBe(600);
  });

  it("returns the nearest end for a value outside the range", () => {
    expect(clamp(50, 200, 600)).toBe(200);
    expect(clamp(5000, 200, 600)).toBe(600);
  });

  it("holds the minimum when the window is too narrow for the range", () => {
    expect(clamp(300, 200, 150)).toBe(200);
    expect(clamp(100, 200, 150)).toBe(200);
  });
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("span (time left on an account)", () => {
  it("shows seconds below a minute, rounded to the nearest", () => {
    expect(span(0)).toBe("0s");
    expect(span(499)).toBe("0s");
    expect(span(500)).toBe("1s");
    expect(span(40 * SECOND)).toBe("40s");
    expect(span(59_499)).toBe("59s");
  });

  it("shows whole minutes from a minute on", () => {
    expect(span(59_500)).toBe("1m");
    expect(span(MINUTE)).toBe("1m");
    expect(span(12 * MINUTE + 59 * SECOND)).toBe("12m");
    expect(span(HOUR - SECOND)).toBe("59m");
  });

  it("shows hours with two-digit minutes from an hour on", () => {
    expect(span(HOUR)).toBe("1h 00m");
    expect(span(2 * HOUR + 5 * MINUTE)).toBe("2h 05m");
    expect(span(DAY - SECOND)).toBe("23h 59m");
  });

  it("shows days and hours from a day on", () => {
    expect(span(DAY)).toBe("1d 0h");
    expect(span(3 * DAY + 4 * HOUR + 59 * MINUTE)).toBe("3d 4h");
  });

  it("shows 0s for a time already past", () => {
    expect(span(-5 * MINUTE)).toBe("0s");
  });
});

describe("until", () => {
  const NOW = Date.parse("2026-12-10T08:00:00Z");

  it("is the time left to a moment in the future", () => {
    expect(until("2026-12-10T10:05:00Z", NOW)).toBe("2h 05m");
    expect(until("2026-12-10T15:00:30+07:00", NOW)).toBe("30s");
  });

  it("is nothing for a moment that has come, or is right now", () => {
    expect(until("2026-12-10T07:59:59Z", NOW)).toBeNull();
    expect(until("2026-12-10T08:00:00Z", NOW)).toBeNull();
  });

  it("is nothing when there is no time, or one that cannot be read", () => {
    expect(until(null, NOW)).toBeNull();
    expect(until(undefined, NOW)).toBeNull();
    expect(until("", NOW)).toBeNull();
    expect(until("next week", NOW)).toBeNull();
  });
});

describe("percent (share of a quota used)", () => {
  it("shows one decimal below ten", () => {
    expect(percent(0.4)).toBe("0.4%");
    expect(percent(5.5)).toBe("5.5%");
    expect(percent(9.94)).toBe("9.9%");
  });

  it("shows no decimal from ten on, and never 10.0%", () => {
    expect(percent(9.96)).toBe("10%");
    expect(percent(10)).toBe("10%");
    expect(percent(42.4)).toBe("42%");
    expect(percent(99.6)).toBe("100%");
    expect(percent(100)).toBe("100%");
  });

  it("shows nothing used as 0%, and next to nothing as 0.0% so it is not taken for none", () => {
    expect(percent(0)).toBe("0%");
    expect(percent(0.04)).toBe("0.0%");
  });
});

describe("amount", () => {
  it("shows a whole number without a decimal and any other with one", () => {
    expect(amount(0)).toBe("0");
    expect(amount(1500)).toBe("1500");
    expect(amount(2.5)).toBe("2.5");
    expect(amount(1234.56)).toBe("1234.6");
  });
});

describe("providerName", () => {
  it("is the product's name for a provider the page knows", () => {
    expect(providerName("codex")).toBe("ChatGPT (Codex)");
    expect(providerName("xai")).toBe("Grok");
    expect(providerName("vertex")).toBe("Vertex AI");
  });

  it("is the id with a capital for any other provider", () => {
    expect(providerName("mistral")).toBe("Mistral");
    expect(providerName("openRouter")).toBe("OpenRouter");
  });

  it("is empty for an empty id", () => {
    expect(providerName("")).toBe("");
  });
});

describe("parse (number fields of the proxy settings)", () => {
  const setting = (key: string) => SETTING_GROUPS.flatMap((g) => g.settings).find((s) => s.key === key) as SettingDef;
  const reserve = setting("five-hour-reserve-percent"); // 0 to 100
  const idle = setting("session-affinity-idle-seconds"); // at least 60

  it("reads a whole number inside the setting's range, the ends included", () => {
    expect(parseNumber(reserve, "0")).toBe(0);
    expect(parseNumber(reserve, "35")).toBe(35);
    expect(parseNumber(reserve, "100")).toBe(100);
    expect(parseNumber(idle, "60")).toBe(60);
  });

  it("refuses a number just outside the range", () => {
    expect(parseNumber(reserve, "101")).toBeNull();
    expect(parseNumber(idle, "59")).toBeNull();
    expect(parseNumber(idle, "31536001")).toBeNull();
  });

  it("reads a number typed with space around it", () => {
    expect(parseNumber(reserve, "  42 ")).toBe(42);
  });

  it("refuses what is not a plain whole number: empty, signed, fractional, exponent, hex, words", () => {
    for (const text of ["", "   ", "-5", "+5", "7.5", "1e2", "0x10", "ten", "12 34"]) {
      expect(parseNumber(reserve, text), JSON.stringify(text)).toBeNull();
    }
  });

  it("refuses any text for a setting that is not a number", () => {
    expect(parseNumber(setting("debug"), "1")).toBeNull();
    expect(parseNumber(setting("routing"), "1")).toBeNull();
  });
});
