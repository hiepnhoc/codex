// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onAnyNotification: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));
// The two tabs of a proxy with a management API have tests of their own.
vi.mock("../src/components/FuseboxAccounts", () => ({
  FuseboxAccounts: ({ def, showNames }: { def: { id: string }; showNames: boolean }) => <div data-testid="accounts" data-proxy={def.id} data-show-names={String(showNames)} />,
}));
vi.mock("../src/components/FuseboxSettings", () => ({
  FuseboxSettings: ({ def }: { def: { id: string } }) => <div data-testid="settings" data-proxy={def.id} />,
}));

import { act, fireEvent, render, within } from "./dom";
import { ProxiesPage } from "../src/components/ProxiesPage";
import { textToB64 } from "../src/lib/fs";
import { shCommand } from "../src/lib/platform";
import { DEFAULT_PROXIES, type ProxyDef } from "../src/lib/proxies";
import { rpc } from "../src/lib/rpc";
import type { CommandExecResponse } from "../src/protocol/v2/CommandExecResponse";

const request = vi.mocked(rpc.request);
const FUSEBOX = DEFAULT_PROXIES[0];
/** A proxy from the user's own list, without a management API. */
const RELAY: ProxyDef = {
  id: "relay",
  name: "Office relay",
  description: "A plain relay to the office gateway.",
  label: "dev.example.relay",
  url: "http://127.0.0.1:9000",
  provider: "relay",
  log: "/var/log/relay.log",
  bin: "/usr/local/bin/relay",
};
const HOME = "/Users/me/.hcodex";

const exec = (stdout: string, exitCode = 0, stderr = ""): CommandExecResponse => ({ exitCode, stdout, stderr });
const RUNNING = "state=running\npid=4242\nsince=Thu Dec 10 08:00:00 2026\nversion=fusebox 0.4.2\n";
const STOPPED = "state=stopped\nversion=fusebox 0.4.2\n";
const MISSING = "state=missing\n";
const LOG = [
  "2026-12-10T08:15:30.123Z  INFO listening on 127.0.0.1:8317",
  "2026-12-10T08:16:00Z  WARN alice@example.com is rate limited (429), cooling for 60s",
  "2026-12-10T08:16:05Z  WARN retrying on bob.tran@example.org",
  "2026-12-10T08:17:10Z ERROR upstream answered 502 for carol@example.net",
  "2026-12-10T08:18:00Z  INFO picked alice@example.com for the session",
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The host: the proxy list in the home folder, what launchd says of each job, each log file, each provider's models. */
let proxiesFile: () => Promise<string>;
let service: Record<string, () => Promise<CommandExecResponse>>;
let logs: Record<string, string[]>;
let models: Record<string, () => Promise<{ data: unknown[] }>>;
let kickstart: (label: string) => Promise<CommandExecResponse>;

type Exec = { command: string[]; timeoutMs: number; outputBytesCap: number; sandboxPolicy: unknown };
const execs = (part: string) =>
  request.mock.calls
    .filter(([method, params]) => method === "command/exec" && (params as Exec).command[2].includes(part))
    .map(([, params]) => params as Exec);
const statusReads = () => execs("launchctl print");
const logReads = () => execs("tail -n");
const restarts = () => execs("launchctl kickstart");
const modelReads = () => request.mock.calls.filter(([method]) => method === "model/list").map(([, params]) => params);

/** Lets the requests under way answer: the proxy list first, then what each card asks for. */
const settle = async () => {
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(0));
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function setup(home = HOME) {
  const view = render(<ProxiesPage home={home} />);
  await settle();
  return view;
}
const useProxies = (...list: ProxyDef[]) => (proxiesFile = async () => JSON.stringify(list));

const cards = () => Array.from(document.querySelectorAll<HTMLElement>("section.proxy"));
const card = (n = 0) => cards()[n];
const badge = (n = 0) => card(n).querySelector(".proxy-head .badge")!;
const dot = (n = 0) => card(n).querySelector(".proxy-head .dot")!;
const restartButton = (n = 0) => card(n).querySelector<HTMLButtonElement>(".proxy-head button")!;
const facts = (n = 0) => {
  const list = card(n).querySelector("dl.proxy-facts")!;
  const terms = Array.from(list.querySelectorAll("dt")).map((dt) => dt.textContent!);
  const values = Array.from(list.querySelectorAll("dd")).map((dd) => dd.textContent!);
  return Object.fromEntries(terms.map((term, i) => [term, values[i]]));
};
const errorLine = (n = 0) => card(n).querySelector(":scope > .error")?.textContent ?? null;
const logBox = (n = 0) => card(n).querySelector<HTMLElement>(".proxy-log")!;
const logLines = (n = 0) =>
  Array.from(logBox(n).querySelectorAll(".log-line")).map((line) => ({
    time: line.querySelector(".log-time")?.textContent ?? null,
    level: line.querySelector(".log-level")?.textContent ?? null,
    text: line.querySelector(".log-text")!.textContent,
  }));
const health = (n = 0) => Array.from(card(n).querySelectorAll(".proxy-health > span")).filter((s) => s.textContent);
const latest = (n = 0) => card(n).querySelector<HTMLElement>(".proxy-latest");
const showNames = (n = 0) => within(card(n)).queryByRole("checkbox") as HTMLInputElement | null;
const tab = (name: string, n = 0) => within(card(n)).getByRole("tab", { name });

beforeEach(() => {
  vi.useFakeTimers();
  proxiesFile = async () => {
    throw new Error("No such file or directory");
  };
  service = { [FUSEBOX.label]: async () => exec(RUNNING), [RELAY.label]: async () => exec(STOPPED) };
  logs = { [FUSEBOX.log]: LOG, [RELAY.log]: [] };
  models = { [FUSEBOX.provider]: async () => ({ data: Array.from({ length: 12 }, (_, i) => ({ id: `model-${i}` })) }), [RELAY.provider]: async () => ({ data: [] }) };
  kickstart = async () => exec("");
  request.mockImplementation((async (method: string, params: Exec & { path: string; modelProvider: string }) => {
    if (method === "fs/readFile") return { dataBase64: textToB64(await proxiesFile()) };
    if (method === "model/list") return models[params.modelProvider]();
    if (method !== "command/exec") throw new Error(`unexpected request ${method}`);
    const script = params.command[2];
    const args = params.command.slice(4);
    if (script.includes("launchctl print")) return service[args[0]]();
    if (script.includes("launchctl kickstart")) return kickstart(args[0]);
    if (script.includes("tail -n")) return logs[args[0]] ? exec(logs[args[0]].join("\n")) : exec("", 1, `tail: ${args[0]}: No such file or directory`);
    throw new Error("unexpected script");
  }) as typeof rpc.request);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ProxiesPage: the list of proxies", () => {
  it("says it is loading until the list has been read", async () => {
    const slow = deferred<string>();
    proxiesFile = () => slow.promise;
    const view = render(<ProxiesPage home={HOME} />);
    expect(view.container.textContent).toBe("Loading…");
    expect(cards()).toHaveLength(0);
    slow.reject(new Error("No such file or directory"));
    await settle();
    expect(cards()).toHaveLength(1);
  });

  it("looks for the user's own list in the hcodex home folder", async () => {
    await setup();
    expect(request.mock.calls[0]).toEqual(["fs/readFile", { path: "/Users/me/.hcodex/proxies.json" }]);
  });

  it("looks in a Windows home folder with spaces as it is given", async () => {
    await setup("C:\\Users\\Some User\\.hcodex");
    expect(request.mock.calls[0]).toEqual(["fs/readFile", { path: "C:\\Users\\Some User\\.hcodex/proxies.json" }]);
  });

  it("shows Fusebox when the user has no list", async () => {
    await setup();
    expect(cards()).toHaveLength(1);
    expect(card().querySelector(".proxy-name")!.textContent).toBe("Fusebox");
    expect(card().querySelector(":scope > .muted.small")!.textContent).toBe("OpenAI, Claude and Gemini compatible proxy over your own accounts.");
  });

  it("shows the user's proxies instead, in the order of the file", async () => {
    useProxies(RELAY, FUSEBOX);
    await setup();
    expect(cards().map((c) => c.querySelector(".proxy-name")!.textContent)).toEqual(["Office relay", "Fusebox"]);
    expect(card(0).querySelector(":scope > .muted.small")!.textContent).toBe("A plain relay to the office gateway.");
  });

  it("falls back to Fusebox when the file is not a list of proxies", async () => {
    proxiesFile = async () => JSON.stringify([{ id: "half", name: "Half a proxy" }]);
    await setup();
    expect(cards().map((c) => c.querySelector(".proxy-name")!.textContent)).toEqual(["Fusebox"]);
  });

  it("says that keys are never shown and names are shortened", async () => {
    await setup();
    const note = document.querySelector(".page-note")!.textContent!;
    expect(note).toContain("Keys stay in each proxy's own config and are never shown here");
    expect(note).toContain("account names are shortened unless you ask for them");
  });

  it("reads the list of another home folder when the home changes, ignoring a late answer for the old one", async () => {
    const old = deferred<string>();
    proxiesFile = () => old.promise;
    const view = render(<ProxiesPage home="/old/home" />);
    useProxies(RELAY);
    view.rerender(<ProxiesPage home="/new/home" />);
    await settle();
    old.resolve(JSON.stringify([FUSEBOX]));
    await settle();
    expect(request.mock.calls.filter(([m]) => m === "fs/readFile").map(([, p]) => (p as { path: string }).path)).toEqual(["/old/home/proxies.json", "/new/home/proxies.json"]);
    expect(cards().map((c) => c.querySelector(".proxy-name")!.textContent)).toEqual(["Office relay"]);
  });
});

describe("ProxiesPage: what a card asks the host", () => {
  it("asks launchd for the job, with the label and the binary as arguments of a fixed script", async () => {
    await setup();
    expect(statusReads()).toHaveLength(1);
    const read = statusReads()[0];
    expect(read).toEqual({
      command: shCommand(read.command[2], "proxy", "com.fusebox.proxy", "~/.local/bin/fusebox"),
      timeoutMs: 10000,
      outputBytesCap: 400_000,
      sandboxPolicy: { type: "dangerFullAccess" },
    });
    expect(read.command[2]).not.toContain("com.fusebox.proxy");
  });

  it("asks the provider that points at the proxy for its models, hidden ones too", async () => {
    await setup();
    expect(modelReads()).toEqual([{ modelProvider: "hibox", includeHidden: true }]);
  });

  it("reads the last two hundred lines of the proxy's log", async () => {
    await setup();
    expect(logReads()).toHaveLength(1);
    const read = logReads()[0];
    expect(read).toEqual({
      command: shCommand(read.command[2], "proxy", "~/Library/Logs/fusebox.log", "200"),
      timeoutMs: 10000,
      outputBytesCap: 400_000,
      sandboxPolicy: { type: "dangerFullAccess" },
    });
  });

  it("asks for each proxy by its own label, log and provider", async () => {
    useProxies(FUSEBOX, RELAY);
    await setup();
    expect(statusReads().map((r) => r.command.slice(4))).toEqual([
      ["com.fusebox.proxy", "~/.local/bin/fusebox"],
      ["dev.example.relay", "/usr/local/bin/relay"],
    ]);
    expect(logReads().map((r) => r.command.slice(4))).toEqual([
      ["~/Library/Logs/fusebox.log", "200"],
      ["/var/log/relay.log", "200"],
    ]);
    expect(modelReads()).toEqual([
      { modelProvider: "hibox", includeHidden: true },
      { modelProvider: "relay", includeHidden: true },
    ]);
  });
});

describe("ProxiesPage: status", () => {
  it("says it is checking until the host answers, and offers no restart yet", async () => {
    service[FUSEBOX.label] = () => new Promise(() => {});
    await setup();
    expect(badge().textContent).toBe("checking…");
    expect(badge().className.trim()).toBe("badge");
    expect(dot().className.trim()).toBe("dot");
    expect(restartButton().disabled).toBe(true);
    expect(facts()).toEqual({ Address: "http://127.0.0.1:8317", Provider: "hibox", Version: "—", Service: "com.fusebox.proxy" });
  });

  it("shows a proxy that runs and serves models as running", async () => {
    await setup();
    expect(badge().textContent).toBe("running");
    expect(badge().className).toBe("badge ok");
    expect(dot().classList.contains("status-ready")).toBe(true);
    expect(restartButton().disabled).toBe(false);
    expect(facts()).toEqual({
      Address: "http://127.0.0.1:8317",
      Provider: "hibox · 12 models",
      Version: "fusebox 0.4.2",
      Service: "com.fusebox.proxy · pid 4242 · since Thu Dec 10 08:00:00 2026",
    });
  });

  it("warns about a proxy that runs but lists no models", async () => {
    models[FUSEBOX.provider] = async () => ({ data: [] });
    await setup();
    expect(badge().textContent).toBe("running, not answering");
    expect(badge().className).toBe("badge warn");
    expect(dot().classList.contains("status-error")).toBe(true);
    expect(facts().Provider).toBe("hibox · no answer to the model list");
    expect(restartButton().disabled).toBe(false);
  });

  it("warns the same way when the model list fails", async () => {
    models[FUSEBOX.provider] = async () => {
      throw new Error("connection refused");
    };
    await setup();
    expect(badge().textContent).toBe("running, not answering");
    expect(errorLine()).toBeNull();
  });

  it("stops waiting for the model list after eight seconds", async () => {
    models[FUSEBOX.provider] = () => new Promise(() => {});
    await setup();
    expect(badge().textContent).toBe("checking…");
    await wait(7_999);
    expect(badge().textContent).toBe("checking…");
    await wait(1);
    expect(badge().textContent).toBe("running, not answering");
  });

  it("shows a job that is loaded but not running as stopped, and lets it be restarted", async () => {
    service[FUSEBOX.label] = async () => exec(STOPPED);
    await setup();
    expect(badge().textContent).toBe("stopped");
    expect(badge().className).toBe("badge warn");
    expect(dot().classList.contains("status-error")).toBe(true);
    expect(restartButton().disabled).toBe(false);
    expect(facts().Service).toBe("com.fusebox.proxy");
    expect(facts().Version).toBe("fusebox 0.4.2");
  });

  it("shows a job launchd does not know as not installed, with nothing to restart", async () => {
    service[FUSEBOX.label] = async () => exec(MISSING);
    await setup();
    expect(badge().textContent).toBe("not installed");
    expect(badge().className).toBe("badge warn");
    expect(restartButton().disabled).toBe(true);
    expect(facts().Version).toBe("—");
  });

  it("shows why the status could not be read", async () => {
    service[FUSEBOX.label] = async () => {
      throw new Error("app-server is not running");
    };
    await setup();
    expect(errorLine()).toBe("Error: app-server is not running");
    expect(badge().textContent).toBe("checking…");
    expect(restartButton().disabled).toBe(true);
  });

  it("drops the error at the next read that works", async () => {
    service[FUSEBOX.label] = async () => {
      throw new Error("app-server is not running");
    };
    await setup();
    service[FUSEBOX.label] = async () => exec(RUNNING);
    await wait(8_000);
    expect(errorLine()).toBeNull();
    expect(badge().textContent).toBe("running");
  });

  it("keeps the last status on screen when a later read fails", async () => {
    await setup();
    service[FUSEBOX.label] = async () => {
      throw new Error("timed out");
    };
    await wait(8_000);
    expect(errorLine()).toBe("Error: timed out");
    expect(badge().textContent).toBe("running");
    expect(facts().Service).toContain("pid 4242");
  });

  it("reads the status and the log again every eight seconds", async () => {
    await setup();
    await wait(7_999);
    expect(statusReads()).toHaveLength(1);
    await wait(1);
    expect(statusReads()).toHaveLength(2);
    expect(logReads()).toHaveLength(2);
    await wait(8_000);
    expect(statusReads()).toHaveLength(3);
  });

  it("shows what changed at the next read", async () => {
    await setup();
    service[FUSEBOX.label] = async () => exec(STOPPED);
    logs[FUSEBOX.log] = [...LOG, "2026-12-10T08:20:00Z ERROR shutting down"];
    await wait(8_000);
    expect(badge().textContent).toBe("stopped");
    expect(logLines()).toHaveLength(6);
  });

  it("stops reading when the page is left", async () => {
    const view = await setup();
    view.unmount();
    await wait(60_000);
    expect(statusReads()).toHaveLength(1);
    expect(logReads()).toHaveLength(1);
  });

  it("shows each proxy's own state", async () => {
    useProxies(FUSEBOX, RELAY);
    await setup();
    expect([badge(0).textContent, badge(1).textContent]).toEqual(["running", "stopped"]);
    expect(facts(1)).toEqual({ Address: "http://127.0.0.1:9000", Provider: "relay · no answer to the model list", Version: "fusebox 0.4.2", Service: "dev.example.relay" });
  });
});

describe("ProxiesPage: log", () => {
  it("shows each line with its local time, its level and its text", async () => {
    await setup();
    // The tests run in Asia/Ho_Chi_Minh, seven hours ahead of the log's UTC.
    expect(logLines()[0]).toEqual({ time: "15:15:30", level: "INFO", text: "listening on 127.0.0.1:8317" });
    expect(logLines()[3]).toEqual({ time: "15:17:10", level: "ERROR", text: "upstream answered 502 for ca…@…" });
  });

  it("colours a line by its level", async () => {
    await setup();
    expect(Array.from(logBox().querySelectorAll(".log-line")).map((l) => l.className)).toEqual(["log-line info", "log-line warn", "log-line warn", "log-line error", "log-line info"]);
  });

  it("shows a line that is not a log record as plain text", async () => {
    logs[FUSEBOX.log] = ["\x1b[1mFusebox 0.4.2\x1b[0m", "  dashboard: http://127.0.0.1:8317"];
    await setup();
    expect(logLines()).toEqual([
      { time: null, level: null, text: "Fusebox 0.4.2" },
      { time: null, level: null, text: "  dashboard: http://127.0.0.1:8317" },
    ]);
  });

  it("says where it looked when the log is empty", async () => {
    logs[FUSEBOX.log] = [];
    await setup();
    expect(logBox().textContent).toBe("No log lines at ~/Library/Logs/fusebox.log.");
    expect(health()[0].textContent).toBe("Last 0 log lines:");
  });

  it("shows the status all the same when the log cannot be read", async () => {
    delete logs[FUSEBOX.log];
    await setup();
    expect(logBox().textContent).toBe("No log lines at ~/Library/Logs/fusebox.log.");
    expect(badge().textContent).toBe("running");
    expect(errorLine()).toBeNull();
  });

  it("counts the errors, the warnings and the rate-limit lines of what it read", async () => {
    await setup();
    expect(health().map((s) => s.textContent)).toEqual(["Last 5 log lines:", "1 errors", "2 warnings", "1 rate-limit lines"]);
    expect(health().map((s) => s.className)).toEqual(["muted", "minus", "warn", "warn"]);
  });

  it("keeps the counts quiet when there is nothing to report", async () => {
    logs[FUSEBOX.log] = [LOG[0]];
    await setup();
    expect(health().map((s) => s.textContent)).toEqual(["Last 1 log lines:", "0 errors", "0 warnings", "0 rate-limit lines"]);
    expect(health().map((s) => s.className)).toEqual(["muted", "muted", "muted", "muted"]);
    expect(latest()).toBeNull();
  });

  it("repeats the latest problem above the log", async () => {
    await setup();
    expect(latest()!.textContent).toBe("ERROR 15:17:10 upstream answered 502 for ca…@…");
    expect(latest()!.querySelector(".minus")!.textContent).toBe("ERROR");
    expect(latest()!.getAttribute("title")).toBe("upstream answered 502 for ca…@…");
  });

  it("shows a warning as the latest problem in the warning colour", async () => {
    logs[FUSEBOX.log] = LOG.slice(0, 3);
    await setup();
    expect(latest()!.textContent).toBe("WARN 15:16:05 retrying on bo…@…");
    expect(latest()!.querySelector(".warn")!.textContent).toBe("WARN");
  });

  it("shows a time it cannot read as the log wrote it", async () => {
    logs[FUSEBOX.log] = ["2026-12-10T99:99:99Z  WARN clock is off"];
    await setup();
    expect(logLines()).toEqual([{ time: "2026-12-10T99:99:99Z", level: "WARN", text: "clock is off" }]);
  });
});

describe("ProxiesPage: account names", () => {
  it("shortens every address in the log unless asked", async () => {
    await setup();
    expect(showNames()!.checked).toBe(false);
    expect(logLines().map((l) => l.text)).toEqual([
      "listening on 127.0.0.1:8317",
      "al…@… is rate limited (429), cooling for 60s",
      "retrying on bo…@…",
      "upstream answered 502 for ca…@…",
      "picked al…@… for the session",
    ]);
    expect(card().textContent).not.toContain("example.com");
  });

  it("shows the addresses in the log and in the latest problem when asked", async () => {
    await setup();
    fireEvent.click(showNames()!);
    expect(showNames()!.checked).toBe(true);
    expect(logLines()[1].text).toBe("alice@example.com is rate limited (429), cooling for 60s");
    expect(logLines()[2].text).toBe("retrying on bob.tran@example.org");
    expect(latest()!.textContent).toBe("ERROR 15:17:10 upstream answered 502 for carol@example.net");
    expect(latest()!.getAttribute("title")).toBe("upstream answered 502 for carol@example.net");
  });

  it("shortens them again when the box is cleared", async () => {
    await setup();
    fireEvent.click(showNames()!);
    fireEvent.click(showNames()!);
    expect(logLines()[4].text).toBe("picked al…@… for the session");
  });

  it("keeps the choice of one proxy to that proxy", async () => {
    useProxies(FUSEBOX, { ...RELAY, log: FUSEBOX.log });
    await setup();
    fireEvent.click(showNames(0)!);
    expect(logLines(0)[4].text).toBe("picked alice@example.com for the session");
    expect(logLines(1)[4].text).toBe("picked al…@… for the session");
  });

  it("puts the box next to the tabs of a proxy that has them, next to the counts otherwise", async () => {
    useProxies(FUSEBOX, RELAY);
    await setup();
    expect(card(0).querySelector(".proxy-tabs input[type='checkbox']")).not.toBeNull();
    expect(card(0).querySelector(".proxy-health input[type='checkbox']")).toBeNull();
    expect(card(1).querySelector(".proxy-health input[type='checkbox']")).not.toBeNull();
    expect(showNames(1)!.closest("label")!.textContent!.trim()).toBe("Show account names");
  });
});

describe("ProxiesPage: following the log", () => {
  /** jsdom lays nothing out: give the log box the sizes a real one would have. */
  const size = (scrollHeight: number, clientHeight: number) => {
    Object.defineProperty(logBox(), "scrollHeight", { configurable: true, value: scrollHeight });
    Object.defineProperty(logBox(), "clientHeight", { configurable: true, value: clientHeight });
  };

  it("stays at the end of the log as new lines arrive", async () => {
    await setup();
    size(900, 200);
    await wait(8_000);
    expect(logBox().scrollTop).toBe(900);
    size(1400, 200);
    await wait(8_000);
    expect(logBox().scrollTop).toBe(1400);
  });

  it("stays where the user scrolled up to", async () => {
    await setup();
    size(900, 200);
    await wait(8_000);
    logBox().scrollTop = 300;
    fireEvent.scroll(logBox());
    size(1400, 200);
    await wait(8_000);
    expect(logBox().scrollTop).toBe(300);
  });

  it("follows again once the user is back at the end, give or take a line", async () => {
    await setup();
    size(900, 200);
    await wait(8_000);
    logBox().scrollTop = 300;
    fireEvent.scroll(logBox());
    logBox().scrollTop = 677;
    fireEvent.scroll(logBox());
    size(1400, 200);
    await wait(8_000);
    expect(logBox().scrollTop).toBe(1400);
  });

  it("does not follow from a full line above the end", async () => {
    await setup();
    size(900, 200);
    await wait(8_000);
    logBox().scrollTop = 676;
    fireEvent.scroll(logBox());
    size(1400, 200);
    await wait(8_000);
    expect(logBox().scrollTop).toBe(676);
  });
});

describe("ProxiesPage: restart", () => {
  it("says what a restart does", async () => {
    await setup();
    expect(restartButton().textContent!.trim()).toBe("Restart");
    expect(restartButton().getAttribute("title")).toBe("Restart the launchd job. Requests in flight are cut.");
    expect(restartButton().classList.contains("danger")).toBe(false);
  });

  it("asks for a second click before restarting", async () => {
    await setup();
    fireEvent.click(restartButton());
    await settle();
    expect(restartButton().textContent!.trim()).toBe("Click again to restart");
    expect(restartButton().classList.contains("danger")).toBe(true);
    expect(restarts()).toHaveLength(0);
  });

  it("forgets the first click after four seconds", async () => {
    await setup();
    fireEvent.click(restartButton());
    await wait(3_999);
    expect(restartButton().textContent!.trim()).toBe("Click again to restart");
    await wait(1);
    expect(restartButton().textContent!.trim()).toBe("Restart");
    expect(restartButton().classList.contains("danger")).toBe(false);
    // The next click is a first click again.
    fireEvent.click(restartButton());
    await settle();
    expect(restarts()).toHaveLength(0);
  });

  it("restarts the launchd job on the second click, with the label as an argument of a fixed script", async () => {
    await setup();
    fireEvent.click(restartButton());
    fireEvent.click(restartButton());
    await settle();
    expect(restarts()).toEqual([
      {
        command: shCommand('launchctl kickstart -k "gui/$(id -u)/$1"', "proxy", "com.fusebox.proxy"),
        timeoutMs: 10000,
        outputBytesCap: 400_000,
        sandboxPolicy: { type: "dangerFullAccess" },
      },
    ]);
  });

  it("says it is restarting and cannot be clicked meanwhile", async () => {
    const slow = deferred<CommandExecResponse>();
    kickstart = () => slow.promise;
    await setup();
    fireEvent.click(restartButton());
    fireEvent.click(restartButton());
    expect(restartButton().textContent!.trim()).toBe("Restarting…");
    expect(restartButton().disabled).toBe(true);
    expect(restartButton().classList.contains("danger")).toBe(false);
    slow.resolve(exec(""));
    await wait(1_500);
    expect(restartButton().textContent!.trim()).toBe("Restart");
    expect(restartButton().disabled).toBe(false);
  });

  it("gives the proxy a second and a half to come back, then reads its status again", async () => {
    await setup();
    service[FUSEBOX.label] = async () => exec(RUNNING.replace("pid=4242", "pid=5151"));
    fireEvent.click(restartButton());
    fireEvent.click(restartButton());
    await wait(1_499);
    expect(statusReads()).toHaveLength(1);
    expect(restartButton().disabled).toBe(true);
    await wait(1);
    await settle();
    expect(statusReads()).toHaveLength(2);
    expect(facts().Service).toBe("com.fusebox.proxy · pid 5151 · since Thu Dec 10 08:00:00 2026");
    expect(restartButton().disabled).toBe(false);
  });

  it("restarts only the proxy whose button was clicked", async () => {
    useProxies(FUSEBOX, RELAY);
    await setup();
    fireEvent.click(restartButton(1));
    expect(restartButton(0).textContent!.trim()).toBe("Restart");
    fireEvent.click(restartButton(1));
    await settle();
    expect(restarts().map((r) => r.command.slice(4))).toEqual([["dev.example.relay"]]);
    expect(restartButton(0).disabled).toBe(false);
  });

  it("says why launchd refused, and can be tried again at once", async () => {
    kickstart = async () => exec("", 113, "Could not find service \"com.fusebox.proxy\" in domain for user gui: 501\n");
    await setup();
    fireEvent.click(restartButton());
    fireEvent.click(restartButton());
    await settle();
    expect(errorLine()).toBe('Error: Could not find service "com.fusebox.proxy" in domain for user gui: 501');
    expect(restartButton().textContent!.trim()).toBe("Restart");
    expect(restartButton().disabled).toBe(false);
    // No status read was added: the restart did not happen.
    expect(statusReads()).toHaveLength(1);
  });

  it("names the exit code when launchd gives no reason", async () => {
    kickstart = async () => exec("", 37);
    await setup();
    fireEvent.click(restartButton());
    fireEvent.click(restartButton());
    await settle();
    expect(errorLine()).toBe("Error: launchctl exited with 37");
  });

  it("shows the reason when the request itself fails", async () => {
    kickstart = async () => {
      throw new Error("app-server is not running");
    };
    await setup();
    fireEvent.click(restartButton());
    fireEvent.click(restartButton());
    await settle();
    expect(errorLine()).toBe("Error: app-server is not running");
    expect(restartButton().disabled).toBe(false);
  });
});

describe("ProxiesPage: tabs of a proxy with a management API", () => {
  it("offers Status, Accounts and Settings, on Status at first", async () => {
    await setup();
    const list = within(card()).getByRole("tablist");
    expect(list.getAttribute("aria-label")).toBe("Fusebox sections");
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Status", "Accounts", "Settings"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(tabs.map((t) => t.classList.contains("on"))).toEqual([true, false, false]);
    expect(within(card()).queryByTestId("accounts")).toBeNull();
    expect(within(card()).queryByTestId("settings")).toBeNull();
  });

  it("has no tabs for a proxy without one", async () => {
    useProxies(RELAY);
    await setup();
    expect(within(card()).queryByRole("tablist")).toBeNull();
    expect(card().querySelector("dl.proxy-facts")).not.toBeNull();
    expect(card().querySelector(".proxy-log")).not.toBeNull();
  });

  it("shows the accounts in place of the status", async () => {
    await setup();
    fireEvent.click(tab("Accounts"));
    expect(tab("Accounts").getAttribute("aria-selected")).toBe("true");
    expect(tab("Status").getAttribute("aria-selected")).toBe("false");
    const accounts = within(card()).getByTestId("accounts");
    expect(accounts.getAttribute("data-proxy")).toBe("fusebox");
    expect(accounts.getAttribute("data-show-names")).toBe("false");
    expect(card().querySelector("dl.proxy-facts")).toBeNull();
    expect(card().querySelector(".proxy-log")).toBeNull();
    expect(card().querySelector(".proxy-health")).toBeNull();
  });

  it("lets the accounts show names with the same box as the log", async () => {
    await setup();
    fireEvent.click(tab("Accounts"));
    fireEvent.click(showNames()!);
    expect(within(card()).getByTestId("accounts").getAttribute("data-show-names")).toBe("true");
    fireEvent.click(tab("Status"));
    expect(showNames()!.checked).toBe(true);
    expect(logLines()[4].text).toBe("picked alice@example.com for the session");
  });

  it("shows the settings, where there are no names to show", async () => {
    await setup();
    fireEvent.click(tab("Settings"));
    expect(within(card()).getByTestId("settings").getAttribute("data-proxy")).toBe("fusebox");
    expect(within(card()).queryByTestId("accounts")).toBeNull();
    expect(showNames()).toBeNull();
    expect(card().querySelector("dl.proxy-facts")).toBeNull();
  });

  it("comes back to the status with its log", async () => {
    await setup();
    fireEvent.click(tab("Settings"));
    fireEvent.click(tab("Status"));
    expect(within(card()).queryByTestId("settings")).toBeNull();
    expect(logLines()).toHaveLength(5);
    expect(facts().Provider).toBe("hibox · 12 models");
  });

  it("keeps the badge and the restart button on every tab", async () => {
    await setup();
    fireEvent.click(tab("Accounts"));
    expect(badge().textContent).toBe("running");
    expect(restartButton().disabled).toBe(false);
    service[FUSEBOX.label] = async () => exec(STOPPED);
    await wait(8_000);
    expect(badge().textContent).toBe("stopped");
  });

  it("keeps the tab of one proxy to that proxy", async () => {
    useProxies(FUSEBOX, { ...FUSEBOX, id: "second", name: "Second Fusebox", label: "com.fusebox.second" });
    service["com.fusebox.second"] = async () => exec(RUNNING);
    await setup();
    fireEvent.click(tab("Settings", 1));
    expect(within(card(1)).getByTestId("settings").getAttribute("data-proxy")).toBe("second");
    expect(within(card(0)).queryByTestId("settings")).toBeNull();
    expect(tab("Status", 0).getAttribute("aria-selected")).toBe("true");
    expect(within(card(1)).getByRole("tablist").getAttribute("aria-label")).toBe("Second Fusebox sections");
  });
});
