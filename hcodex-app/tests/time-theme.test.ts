import { describe, expect, it, vi } from "vitest";
import { elapsed } from "../src/lib/time";
import { SURFACE, monacoTheme } from "../src/lib/theme";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

describe("elapsed", () => {
  it("shows whole seconds below a minute, rounding down", () => {
    expect(elapsed(0)).toBe("0s");
    expect(elapsed(999)).toBe("0s");
    expect(elapsed(1000)).toBe("1s");
    expect(elapsed(12_700)).toBe("12s");
  });

  it("turns to minutes at exactly 60 000 ms, not one millisecond before", () => {
    expect(elapsed(59_999)).toBe("59s");
    expect(elapsed(60_000)).toBe("1m 00s");
  });

  it("shows minutes with two-digit seconds", () => {
    expect(elapsed(2 * MINUTE + 14 * SECOND)).toBe("2m 14s");
    expect(elapsed(10 * MINUTE + 5 * SECOND)).toBe("10m 05s");
  });

  it("turns to hours at exactly one hour, not one millisecond before", () => {
    expect(elapsed(HOUR - 1)).toBe("59m 59s");
    expect(elapsed(HOUR)).toBe("1h 00m");
  });

  it("shows hours with two-digit minutes and no seconds", () => {
    expect(elapsed(HOUR + 3 * MINUTE + 59 * SECOND)).toBe("1h 03m");
    expect(elapsed(27 * HOUR + 30 * MINUTE)).toBe("27h 30m");
  });

  it("shows 0s for a negative time, as when two clocks disagree", () => {
    expect(elapsed(-5000)).toBe("0s");
  });
});

describe("monacoTheme", () => {
  it("names the editor theme of each colour scheme", () => {
    expect(monacoTheme("light")).toBe("hcodex-light");
    expect(monacoTheme("dark")).toBe("hcodex-dark");
  });
});

describe("SURFACE", () => {
  it("gives each scheme a text colour that stands out from its background", () => {
    // Relative luminance of an `#rrggbb` colour, per WCAG.
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const scheme of ["dark", "light"] as const) {
      const [hi, lo] = [luminance(SURFACE[scheme].foreground), luminance(SURFACE[scheme].background)].sort((a, b) => b - a);
      expect((hi + 0.05) / (lo + 0.05), scheme).toBeGreaterThan(7);
    }
    expect(luminance(SURFACE.dark.background)).toBeLessThan(luminance(SURFACE.light.background));
  });
});

describe("theme.ts at load", () => {
  it("loads where there is no window, and where the system prefers light", async () => {
    vi.resetModules();
    await expect(import("../src/lib/theme")).resolves.toHaveProperty("useColorScheme");

    const matchMedia = vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal("window", { matchMedia });
    vi.resetModules();
    await import("../src/lib/theme");
    expect(matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: light)");
  });
});
