import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

import { DEFAULT_PROXIES, loadProxies, logHealth, maskAccounts, parseLog, proxyLog, proxyStatus, restartProxy, type LogLine } from "../src/lib/proxies";
import { textToB64 } from "../src/lib/fs";
import { rpc } from "../src/lib/rpc";

const request = vi.mocked(rpc.request);
const FUSEBOX = DEFAULT_PROXIES[0];

describe("maskAccounts", () => {
  it("keeps two letters of an e-mail address and hides the rest", () => {
    expect(maskAccounts("picked alice@example.com for the session")).toBe("picked al…@… for the session");
  });

  it("masks every address of a line", () => {
    expect(maskAccounts("alice@example.com -> bob.smith+work@mail.example.org")).toBe("al…@… -> bo…@…");
  });

  it("shows no more than there is of a one-letter name", () => {
    expect(maskAccounts("a@b.co")).toBe("a…@…");
  });

  it("leaves text without an address as it is", () => {
    expect(maskAccounts("retry @ 12:00, 3 accounts")).toBe("retry @ 12:00, 3 accounts");
    expect(maskAccounts("")).toBe("");
  });

  it("masks each address again on a second call", () => {
    // The pattern is global and shared: a leftover position would skip a match.
    expect(maskAccounts("alice@example.com")).toBe("al…@…");
    expect(maskAccounts("alice@example.com")).toBe("al…@…");
  });
});

describe("parseLog", () => {
  it("splits a line into time, level and text", () => {
    expect(parseLog(["2026-12-10T08:15:30.123Z  INFO listening on 127.0.0.1:8317"])).toEqual([
      { time: "2026-12-10T08:15:30.123Z", level: "INFO", text: "listening on 127.0.0.1:8317" },
    ]);
  });

  it("reads a time without fraction or zone, and every level", () => {
    const lines = parseLog(["2026-12-10T08:15:30 WARN slow", "2026-12-10T08:15:31Z ERROR boom", "2026-12-10T08:15:32Z DEBUG detail"]);
    expect(lines.map((l) => [l.time, l.level, l.text])).toEqual([
      ["2026-12-10T08:15:30", "WARN", "slow"],
      ["2026-12-10T08:15:31Z", "ERROR", "boom"],
      ["2026-12-10T08:15:32Z", "DEBUG", "detail"],
    ]);
  });

  it("shows TRACE lines as DEBUG", () => {
    expect(parseLog(["2026-12-10T08:15:30Z TRACE poll"])[0].level).toBe("DEBUG");
  });

  it("keeps a line that is not a log record whole, with no time or level", () => {
    expect(parseLog(["  Fusebox 1.4.2", "2026-12-10T08:15:30Z FATAL unknown level", ""])).toEqual([
      { time: "", level: "", text: "  Fusebox 1.4.2" },
      { time: "", level: "", text: "2026-12-10T08:15:30Z FATAL unknown level" },
      { time: "", level: "", text: "" },
    ]);
  });

  it("strips terminal colour codes before reading the line", () => {
    expect(parseLog(["\x1b[1;32mFusebox\x1b[0m ready", "\x1b[2m2026-12-10T08:15:30Z\x1b[0m \x1b[33mWARN\x1b[0m quota at 91%"])).toEqual([
      { time: "", level: "", text: "Fusebox ready" },
      { time: "2026-12-10T08:15:30Z", level: "WARN", text: "quota at 91%" },
    ]);
  });

  it("returns nothing for no lines", () => {
    expect(parseLog([])).toEqual([]);
  });
});

const line = (level: LogLine["level"], text: string, time = "2026-12-10T08:00:00Z"): LogLine => ({ time, level, text });

describe("logHealth", () => {
  it("reports nothing wrong for an empty or quiet log", () => {
    expect(logHealth([])).toEqual({ warnings: 0, errors: 0, rateLimited: 0, latest: null });
    expect(logHealth([line("INFO", "started"), line("DEBUG", "tick"), line("", "banner")])).toEqual({ warnings: 0, errors: 0, rateLimited: 0, latest: null });
  });

  it("counts warnings and errors apart", () => {
    const health = logHealth([line("WARN", "a"), line("ERROR", "b"), line("WARN", "c"), line("INFO", "d")]);
    expect(health).toMatchObject({ warnings: 2, errors: 1 });
  });

  it("gives the last warning or error as the latest problem, not a later info line", () => {
    const last = line("WARN", "upstream slow", "2026-12-10T09:00:00Z");
    expect(logHealth([line("ERROR", "boom"), last, line("INFO", "recovered")]).latest).toBe(last);
  });

  it("counts lines that speak of a rate limit, at any level and in any spelling", () => {
    const health = logHealth([
      line("WARN", "upstream answered 429"),
      line("INFO", "account cooling: rate limit"),
      line("ERROR", "Rate-Limited by provider"),
      line("DEBUG", "ratelimit window reset"),
      line("INFO", "all good"),
    ]);
    expect(health.rateLimited).toBe(4);
  });

  it("does not take 429 inside a longer number for a rate limit", () => {
    expect(logHealth([line("INFO", "served 14290 requests"), line("INFO", "port 4290")]).rateLimited).toBe(0);
  });
});

describe("loadProxies", () => {
  const custom = { id: "mine", name: "Mine", description: "A proxy of my own.", label: "com.me.proxy", url: "http://127.0.0.1:9000", provider: "mine", log: "~/mine.log", bin: "~/bin/mine" };
  const fileSays = (text: string) => request.mockResolvedValue({ dataBase64: textToB64(text) });

  it("reads proxies.json from the hcodex home, also below a Windows home", async () => {
    fileSays(JSON.stringify([custom]));
    await loadProxies("C:\\Users\\me\\.hcodex");
    expect(request).toHaveBeenCalledWith("fs/readFile", { path: "C:\\Users\\me\\.hcodex/proxies.json" });
  });

  it("replaces the built-in list with a valid file", async () => {
    fileSays(JSON.stringify([custom]));
    await expect(loadProxies("/home/me/.hcodex")).resolves.toEqual([custom]);
  });

  it("uses the built-in Fusebox when there is no file", async () => {
    request.mockRejectedValue(new Error("fs/readFile: No such file or directory"));
    await expect(loadProxies("/home/me/.hcodex")).resolves.toBe(DEFAULT_PROXIES);
  });

  it("uses the built-in list when the file is not JSON, not a list, or an empty list", async () => {
    for (const text of ["{not json", JSON.stringify(custom), "[]"]) {
      fileSays(text);
      await expect(loadProxies("/home/me/.hcodex"), text).resolves.toBe(DEFAULT_PROXIES);
    }
  });

  it("uses the built-in list when any entry misses a field or has an empty one", async () => {
    const { log: _log, ...withoutLog } = custom;
    for (const list of [[custom, withoutLog], [{ ...custom, url: "" }], [{ ...custom, provider: 7 }], [custom, null]]) {
      fileSays(JSON.stringify(list));
      await expect(loadProxies("/home/me/.hcodex"), JSON.stringify(list)).resolves.toBe(DEFAULT_PROXIES);
    }
  });
});

describe("proxyStatus", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The service script prints `stdout`; the provider lists `models` (or fails, or never answers). */
  function host(stdout: string, models: string[] | Error | "never") {
    request.mockImplementation((method: string) => {
      if (method === "command/exec") return Promise.resolve({ exitCode: 0, stdout, stderr: "" });
      if (models === "never") return new Promise(() => {});
      return models instanceof Error ? Promise.reject(models) : Promise.resolve({ data: models.map((model) => ({ model })) });
    });
  }

  it("reads state, pid, start time and version of a running proxy, and counts its models", async () => {
    vi.useFakeTimers();
    host("state=running\npid=4242\nsince=Thu Dec 10 08:00:00 2026\nversion=fusebox 1.4.2 (rev a=b)\n", ["a", "b", "c"]);
    await expect(proxyStatus(FUSEBOX)).resolves.toEqual({ state: "running", pid: "4242", since: "Thu Dec 10 08:00:00 2026", version: "fusebox 1.4.2 (rev a=b)", models: 3 });
  });

  it("reports a stopped proxy without pid, and no models when the provider fails", async () => {
    vi.useFakeTimers();
    host("state=stopped\n", new Error("connection refused"));
    await expect(proxyStatus(FUSEBOX)).resolves.toEqual({ state: "stopped", pid: null, since: null, version: null, models: null });
  });

  it("counts a proxy as missing when the script says so, says nothing, or says something else", async () => {
    vi.useFakeTimers();
    for (const stdout of ["state=missing\n", "", "state=loading\n", "launchctl: command not found\n"]) {
      host(stdout, []);
      expect((await proxyStatus(FUSEBOX)).state, JSON.stringify(stdout)).toBe("missing");
    }
  });

  it("stops waiting for the model list after 8 seconds", async () => {
    vi.useFakeTimers();
    host("state=running\npid=1\n", "never");
    let status: Awaited<ReturnType<typeof proxyStatus>> | undefined;
    void proxyStatus(FUSEBOX).then((s) => (status = s));
    await vi.advanceTimersByTimeAsync(7999);
    expect(status).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(status).toMatchObject({ state: "running", pid: "1", models: null });
  });
});

describe("proxyLog", () => {
  it("returns the lines of the log without the empty ones", async () => {
    request.mockResolvedValue({ exitCode: 0, stdout: "one\n\ntwo\n", stderr: "" });
    await expect(proxyLog(FUSEBOX, 50)).resolves.toEqual(["one", "two"]);
    const command = (request.mock.lastCall as [string, { command: string[] }])[1].command;
    expect(command.slice(-3)).toEqual(["proxy", FUSEBOX.log, "50"]);
  });

  it("fails with what tail said, or with the log's path when it said nothing", async () => {
    request.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "tail: fusebox.log: No such file or directory\n" });
    await expect(proxyLog(FUSEBOX)).rejects.toThrow("tail: fusebox.log: No such file or directory");
    request.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "" });
    await expect(proxyLog(FUSEBOX)).rejects.toThrow(`cannot read ${FUSEBOX.log}`);
  });
});

describe("restartProxy", () => {
  it("passes the job label as an argument, never inside the script", async () => {
    request.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    await restartProxy({ ...FUSEBOX, label: "com.x; rm -rf ~" });
    const command = (request.mock.lastCall as [string, { command: string[] }])[1].command;
    const [script, name, label] = command.slice(-3);
    expect([name, label]).toEqual(["proxy", "com.x; rm -rf ~"]);
    expect(script).not.toContain("rm -rf");
  });

  it("fails with launchctl's message, or its exit code when it printed none", async () => {
    request.mockResolvedValue({ exitCode: 113, stdout: "", stderr: "Could not find service\n" });
    await expect(restartProxy(FUSEBOX)).rejects.toThrow("Could not find service");
    request.mockResolvedValue({ exitCode: 113, stdout: "", stderr: "" });
    await expect(restartProxy(FUSEBOX)).rejects.toThrow("launchctl exited with 113");
  });
});
