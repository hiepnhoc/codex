import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { openUrl } = vi.hoisted(() => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

/** `inTauri` is read once, when the module loads, so each case loads its own copy. */
async function load(desktop: boolean) {
  vi.resetModules();
  const open = vi.fn();
  vi.stubGlobal("location", { search: "", host: "localhost:1420" });
  vi.stubGlobal("window", desktop ? { open, __TAURI_INTERNALS__: {} } : { open });
  const { openExternal } = await import("../src/lib/open");
  return { openExternal, open };
}

describe("opening a web address", () => {
  beforeEach(() => void openUrl.mockResolvedValue(undefined));
  afterEach(() => vi.resetModules());

  it("goes to the system browser in the desktop app", async () => {
    const { openExternal, open } = await load(true);
    openExternal("https://example.com/a?b=1");
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalledExactlyOnceWith("https://example.com/a?b=1"));
    expect(open).not.toHaveBeenCalled();
  });

  it("goes to a new tab that cannot reach the page in a browser", async () => {
    const { openExternal, open } = await load(false);
    openExternal("HTTP://localhost:3000/");
    expect(open).toHaveBeenCalledExactlyOnceWith("HTTP://localhost:3000/", "_blank", "noopener,noreferrer");
    expect(openUrl).not.toHaveBeenCalled();
  });

  // The addresses come from what a model wrote: the system would start a program for these.
  it.each(["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ms-settings:", "C:\\Windows\\notepad.exe", "", " https://example.com", "ftp://example.com"])(
    "refuses %j",
    async (url) => {
      for (const desktop of [true, false]) {
        const { openExternal, open } = await load(desktop);
        openExternal(url);
        await Promise.resolve();
        expect(open).not.toHaveBeenCalled();
      }
      await new Promise((r) => setTimeout(r, 5));
      expect(openUrl).not.toHaveBeenCalled();
    },
  );

  it("says so in the console when the system cannot open it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    openUrl.mockRejectedValue("no browser");
    const { openExternal } = await load(true);
    openExternal("https://example.com/");
    await vi.waitFor(() => expect(warn).toHaveBeenCalledExactlyOnceWith("open link:", "no browser"));
  });
});
