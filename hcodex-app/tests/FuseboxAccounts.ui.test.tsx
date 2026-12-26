// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));
vi.mock("../src/lib/open", () => ({ openExternal: vi.fn() }));

import { act, fireEvent, render, screen, within } from "./dom";
import { FuseboxAccounts } from "../src/components/FuseboxAccounts";
import type { AccountTest, UsageLimit, UsageWindow } from "../src/lib/fusebox";
import { openExternal } from "../src/lib/open";
import { shCommand } from "../src/lib/platform";
import { DEFAULT_PROXIES, type ProxyDef } from "../src/lib/proxies";
import { rpc } from "../src/lib/rpc";
import type { CommandExecResponse } from "../src/protocol/v2/CommandExecResponse";

const request = vi.mocked(rpc.request);
const open = vi.mocked(openExternal);
const FUSEBOX = DEFAULT_PROXIES[0];

const NOW = Date.parse("2026-12-10T08:00:00Z");
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (msFromNow: number) => new Date(NOW + msFromNow).toISOString();

/** An account as the proxy's API lists it. */
type RawAccount = {
  id: string;
  provider: string;
  label: string;
  kind: string;
  disabled: boolean;
  cooldowns: Record<string, string>;
  cooldown_kinds: Record<string, string>;
  quota_reset_unknown: boolean;
  last_error: string | null;
  last_error_id: string | null;
  last_used: string | null;
  expires_at: string | null;
  priority: number;
  quota: { plan: string | null; windows: UsageWindow[]; limits: UsageLimit[] } | null;
  counters: { requests: number; failures: number } | null;
  models: string[] | null;
};

const account = (over: Partial<RawAccount> = {}): RawAccount => ({
  id: "acc-1",
  provider: "codex",
  label: "alice@example.com",
  kind: "oauth",
  disabled: false,
  cooldowns: {},
  cooldown_kinds: {},
  quota_reset_unknown: false,
  last_error: null,
  last_error_id: null,
  last_used: null,
  expires_at: null,
  priority: 0,
  quota: null,
  counters: null,
  models: null,
  ...over,
});
const limit = (over: Partial<UsageLimit>): UsageLimit => ({ id: "limit", name: "Limit", used_percent: null, used: null, limit: null, remaining: null, unit: null, unlimited: null, resets_at: null, ...over });
const quota = (windows: UsageWindow[], limits: UsageLimit[] = [], plan: string | null = null) => ({ plan, windows, limits });

/** One call of the management API, read back from the curl command line. */
type Call = { method: string; path: string; body: unknown };
const answer = (body: unknown, status = 200): CommandExecResponse => ({ exitCode: 0, stdout: `${JSON.stringify(body)}\n${status}`, stderr: "" });
const unreachable: CommandExecResponse = { exitCode: 7, stdout: "", stderr: "curl: (7) Failed to connect to 127.0.0.1 port 8317\n" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The accounts as the proxy holds them. The actions change them, like the real API does. */
let server: RawAccount[];
let calls: Call[];
let testResult: AccountTest;
/** Set by a test to answer one kind of call differently. */
let override: (call: Call) => CommandExecResponse | Promise<CommandExecResponse> | undefined;

function respond(call: Call): CommandExecResponse {
  if (call.method === "GET" && call.path === "accounts") return answer(server);
  const match = /^accounts\/([^/]+)(?:\/(.+))?$/.exec(call.path);
  const id = match ? decodeURIComponent(match[1]) : "";
  const found = server.find((a) => a.id === id);
  if (!found) return answer({ error: "no such account" }, 404);
  const change = (over: Partial<RawAccount>) => (server = server.map((a) => (a.id === id ? { ...a, ...over } : a)));
  const body = call.body as { disabled: boolean; priority: number; error_id: string };
  if (call.method === "DELETE" && !match![2]) server = server.filter((a) => a.id !== id);
  else if (call.method !== "POST") return answer({ error: "method not allowed" }, 405);
  else if (match![2] === "toggle") change({ disabled: body.disabled });
  else if (match![2] === "priority") change({ priority: body.priority });
  else if (match![2] === "error/clear") change(found.last_error_id === body.error_id ? { last_error: null, last_error_id: null } : {});
  else if (match![2] === "test") return answer(testResult);
  else if (match![2] !== "refresh" && match![2] !== "quota/refresh") return answer({ error: "not found" }, 404);
  return answer({ ok: true });
}

/** Lets the calls under way answer. Timers are fake in this file, so the clock stands still at NOW. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function setup(accounts: RawAccount[] = [account()], props: { def?: ProxyDef; showNames?: boolean } = {}) {
  server = accounts;
  const view = render(<FuseboxAccounts def={props.def ?? FUSEBOX} showNames={props.showNames ?? false} />);
  await settle();
  return view;
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>(".account"));
const names = () => rows().map((r) => r.querySelector(".account-name .ellipsis")!.textContent);
/** The n-th account on the page. */
const row = (n = 0) => rows()[n];
const rowButton = (n = 0) => row(n).querySelector<HTMLButtonElement>(".account-row")!;
const badge = (n = 0) => row(n).querySelector(".account-row .badge")!;
const detail = (n = 0) => row(n).querySelector<HTMLElement>(".account-detail");
const expand = (n = 0) => fireEvent.click(rowButton(n));
const action = (name: string | RegExp, n = 0) => within(detail(n)!).getByRole("button", { name }) as HTMLButtonElement;
const actionNames = (n = 0) => Array.from(detail(n)!.querySelectorAll(".account-actions button")).map((b) => b.textContent!.trim());
const note = (n = 0) => detail(n)!.querySelector(".account-note");
const facts = (n = 0) => {
  const list = detail(n)!.querySelector("dl")!;
  const terms = Array.from(list.querySelectorAll("dt")).map((dt) => dt.textContent!);
  const values = Array.from(list.querySelectorAll("dd"));
  return Object.fromEntries(terms.map((term, i) => [term, values[i]]));
};
const priority = (n = 0) => within(detail(n)!).getByLabelText("Priority") as HTMLInputElement;
const head = () => document.querySelector(".accounts-head")!;
const tally = () =>
  Array.from(head().querySelectorAll(":scope > span"))
    .map((s) => s.textContent!.trim())
    .filter(Boolean);
const errorLine = () => document.querySelector(".accounts > .error")?.textContent ?? null;
/** Everything but the reads of the list. */
const actions = () => calls.filter((c) => !(c.method === "GET" && c.path === "accounts"));
const lists = () => calls.filter((c) => c.method === "GET" && c.path === "accounts").length;
/** Click an action of the open account and let it finish. */
const run = async (name: string | RegExp, n = 0) => {
  fireEvent.click(action(name, n));
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  server = [];
  calls = [];
  testResult = { ok: true, status: 200, model: "gpt-5-mini", ms: 420, reply: "ok", error: null };
  override = () => undefined;
  request.mockImplementation((async (method: string, params: { command: string[] }) => {
    if (method !== "command/exec") throw new Error(`unexpected request ${method}`);
    const [, verb, path, body] = params.command.slice(4);
    const call: Call = { method: verb, path, body: body ? JSON.parse(body) : undefined };
    calls.push(call);
    return (await override(call)) ?? respond(call);
  }) as typeof rpc.request);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("FuseboxAccounts: reading the accounts", () => {
  it("says it is loading until the proxy answers", async () => {
    const slow = deferred<CommandExecResponse>();
    override = () => slow.promise;
    render(<FuseboxAccounts def={FUSEBOX} showNames={false} />);
    expect(document.querySelector(".muted.small")?.textContent).toBe("Loading accounts…");
    await act(async () => {
      slow.resolve(answer([account()]));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(names()).toEqual(["al…@…"]);
  });

  it("asks the proxy's own API with curl on the host, outside the sandbox", async () => {
    await setup();
    expect(request).toHaveBeenCalledTimes(1);
    const [method, params] = request.mock.calls[0] as [string, { command: string[] }];
    expect(method).toBe("command/exec");
    expect(params).toEqual({
      command: shCommand(params.command[2], "proxy", "http://127.0.0.1:8317", "GET", "accounts", ""),
      timeoutMs: 40000,
      outputBytesCap: 400_000,
      sandboxPolicy: { type: "dangerFullAccess" },
    });
  });

  it("explains that the app keeps no key when the proxy asks for one, and points to the dashboard", async () => {
    override = () => answer({ error: "management key required" }, 401);
    await setup();
    expect(document.querySelector(".proxy-locked span")!.textContent).toBe(
      "Fusebox asks for its management key. This app does not read or keep keys, so its accounts are managed in its own dashboard.",
    );
    expect(document.querySelector(".accounts")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open the dashboard" }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("http://127.0.0.1:8317");
  });

  it("shows what the proxy said when it forbids the request", async () => {
    override = () => answer({ error: "The management API only answers this machine." }, 403);
    await setup();
    expect(document.querySelector(".proxy-locked span")!.textContent).toBe("The management API only answers this machine.");
  });

  it("shows why the proxy could not be reached, as an error", async () => {
    override = () => unreachable;
    await setup();
    expect(document.querySelector(".error.small")!.textContent).toBe("Failed to connect to 127.0.0.1 port 8317");
    expect(document.querySelector(".accounts")).toBeNull();
    expect(document.querySelector(".proxy-locked")).toBeNull();
  });

  it("shows the reason when the request itself fails", async () => {
    override = () => {
      throw new Error("app-server is not running");
    };
    await setup();
    expect(document.querySelector(".error.small")!.textContent).toBe("Error: app-server is not running");
  });
});

describe("FuseboxAccounts: keeping up to date", () => {
  it("reads the accounts again every fifteen seconds", async () => {
    await setup();
    await wait(14_999);
    expect(lists()).toBe(1);
    await wait(1);
    expect(lists()).toBe(2);
    await wait(15_000);
    expect(lists()).toBe(3);
  });

  it("shows what changed at the proxy", async () => {
    await setup([account()]);
    server = [account({ disabled: true }), account({ id: "acc-2", label: "bob@example.com" })];
    await wait(15_000);
    expect(names()).toEqual(["al…@…", "bo…@…"]);
    expect(badge(0).textContent).toBe("Disabled");
  });

  it("counts a cooldown down with each read", async () => {
    await setup([account({ cooldowns: { "*": at(2 * HOUR) } })]);
    expect(badge().textContent).toBe("Cooling · 2h 00m left");
    await wait(15_000);
    expect(badge().textContent).toBe("Cooling · 1h 59m left");
  });

  it("shows an account as ready again once its cooldown has run out", async () => {
    await setup([account({ cooldowns: { "*": at(10 * SECOND) } })]);
    expect(badge().textContent).toBe("Cooling · 10s left");
    await wait(15_000);
    expect(badge().textContent).toBe("Ready");
    expect(tally()).toEqual(["1 account", "1 ready"]);
  });

  it("keeps the list and says so above it when a later read fails", async () => {
    await setup();
    override = () => unreachable;
    await wait(15_000);
    expect(errorLine()).toBe("Failed to connect to 127.0.0.1 port 8317");
    expect(names()).toEqual(["al…@…"]);
  });

  it("drops the message once the proxy answers again", async () => {
    await setup();
    override = () => unreachable;
    await wait(15_000);
    override = () => undefined;
    await wait(15_000);
    expect(errorLine()).toBeNull();
    expect(names()).toEqual(["al…@…"]);
  });

  it("hides the list behind the explanation when a later read asks for the key", async () => {
    await setup();
    override = () => answer({ error: "management key required" }, 401);
    await wait(15_000);
    expect(document.querySelector(".proxy-locked")).not.toBeNull();
    expect(document.querySelector(".accounts")).toBeNull();
  });

  it("stops reading when the tab is left", async () => {
    const view = await setup();
    view.unmount();
    await wait(60_000);
    expect(lists()).toBe(1);
  });

  it("ignores an answer that arrives after the tab was left", async () => {
    const slow = deferred<CommandExecResponse>();
    override = () => slow.promise;
    const view = render(<FuseboxAccounts def={FUSEBOX} showNames={false} />);
    view.unmount();
    await act(async () => {
      slow.reject(new Error("too late"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(view.container.innerHTML).toBe("");
  });
});

describe("FuseboxAccounts: summary", () => {
  it("says there are no accounts and where to connect one", async () => {
    await setup([]);
    expect(tally()).toEqual(["0 accounts", "0 ready"]);
    expect(document.querySelector(".accounts > .muted.pad")?.textContent).toBe("No accounts yet. Connect one in Fusebox's dashboard.");
    expect(rows()).toHaveLength(0);
  });

  it("counts one account in the singular", async () => {
    await setup([account()]);
    expect(tally()).toEqual(["1 account", "1 ready"]);
    expect(document.querySelector(".accounts > .muted.pad")).toBeNull();
  });

  it("counts the accounts by state, leaving out the states nobody is in", async () => {
    await setup([
      account({ id: "a" }),
      account({ id: "b" }),
      account({ id: "c", cooldowns: { "*": at(HOUR) } }),
      account({ id: "d", last_error: "upstream 500" }),
      account({ id: "e", cooldowns: { "gpt-5": at(HOUR) }, cooldown_kinds: { "gpt-5": "credit" } }),
      account({ id: "f", disabled: true, last_error: "upstream 500" }),
    ]);
    expect(tally()).toEqual(["6 accounts", "2 ready", "1 cooling", "2 failing", "1 disabled"]);
    expect(head().querySelector(".plus")!.textContent).toBe("2 ready");
    expect(head().querySelector(".warn")!.textContent).toBe("1 cooling");
    expect(head().querySelector(".minus")!.textContent).toBe("2 failing");
  });

  it("opens the proxy's dashboard to connect an account", async () => {
    await setup();
    const connect = screen.getByRole("button", { name: "Connect an account" });
    expect(connect.getAttribute("title")).toBe("Signing in to a provider happens in Fusebox's own dashboard");
    fireEvent.click(connect);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("http://127.0.0.1:8317");
  });
});

describe("FuseboxAccounts: groups", () => {
  it("groups the accounts by provider, in alphabetical order of the provider, with a count", async () => {
    await setup([
      account({ id: "1", provider: "mistral", label: "m@example.com" }),
      account({ id: "2", provider: "codex", label: "first@example.com" }),
      account({ id: "3", provider: "claude", label: "c@example.com" }),
      account({ id: "4", provider: "codex", label: "second@example.com" }),
    ]);
    expect(Array.from(document.querySelectorAll(".account-group-title")).map((t) => t.textContent)).toEqual(["Claude · 1", "ChatGPT (Codex) · 2", "Mistral · 1"]);
    // Inside a group the proxy's order is kept.
    expect(names()).toEqual(["c…@…", "fi…@…", "se…@…", "m…@…"]);
  });
});

describe("FuseboxAccounts: an account's row", () => {
  it("shortens the account's e-mail address unless names are asked for", async () => {
    await setup([account({ label: "alice.nguyen@example.com" })]);
    expect(names()).toEqual(["al…@…"]);
    expect(document.querySelector(".accounts")!.textContent).not.toContain("alice.nguyen");
  });

  it("shows the address in full when names are asked for", async () => {
    await setup([account({ label: "alice.nguyen@example.com" })], { showNames: true });
    expect(names()).toEqual(["alice.nguyen@example.com"]);
  });

  it("shows a name that is not an address as it is", async () => {
    await setup([account({ kind: "api-key", label: "Khoá của nhóm (work)" })]);
    expect(names()).toEqual(["Khoá của nhóm (work)"]);
  });

  it("says the plan, how the account signs in and how many models it serves", async () => {
    await setup([
      account({ id: "1", quota: quota([], [], "Plus"), models: ["gpt-5", "gpt-5-mini", "o3"] }),
      account({ id: "2", kind: "api-key", label: "work key" }),
    ]);
    const sub = (n: number) => row(n).querySelector(".account-name .tiny")!.textContent;
    expect(sub(0)).toBe("Plus · sign-in · 3 models");
    expect(sub(1)).toBe("API key · 0 models");
  });

  it.each([
    ["ready", account(), "Ready", "ok", "status-ready"],
    ["cooling as a whole", account({ cooldowns: { "*": at(2 * HOUR) } }), "Cooling · 2h 00m left", "warn", "status-warn"],
    ["cooling on one model", account({ cooldowns: { "gpt-5": at(30 * MINUTE) } }), "Cooling · gpt-5 · 30m left", "warn", "status-warn"],
    ["out of quota", account({ cooldowns: { "*": at(3 * DAY + 4 * HOUR) }, cooldown_kinds: { "*": "quota" } }), "Quota used up · 3d 4h left", "warn", "status-warn"],
    ["out of quota with no known reset", account({ cooldowns: { "*": at(DAY) }, cooldown_kinds: { "*": "quota" }, quota_reset_unknown: true }), "Quota used up", "warn", "status-warn"],
    ["out of credit", account({ cooldowns: { "*": at(45 * SECOND) }, cooldown_kinds: { "*": "credit" } }), "Out of credit · 45s left", "err", "status-error"],
    ["failing", account({ last_error: "upstream answered 500" }), "Error", "err", "status-error"],
    ["signed out", account({ last_error: "invalid_grant: refresh token revoked" }), "Sign-in expired", "err", "status-error"],
  ])("shows an account that is %s", async (_name, raw, text, tone, dot) => {
    await setup([raw]);
    expect(badge().textContent).toBe(text);
    expect(badge().className).toBe(`badge ${tone}`);
    expect(row().querySelector(".account-row .dot")!.classList.contains(dot)).toBe(true);
    expect(row().classList.contains("off")).toBe(false);
  });

  it("shows a disabled account greyed, whatever else is wrong with it", async () => {
    await setup([account({ disabled: true, cooldowns: { "*": at(HOUR) }, last_error: "invalid_grant" })]);
    expect(badge().textContent).toBe("Disabled");
    expect(badge().className.trim()).toBe("badge");
    expect(row().classList.contains("off")).toBe(true);
    expect(row().querySelector(".account-row .dot")!.className.trim()).toBe("dot");
  });

  it("takes an API key that answers 401 for an error, not for an expired sign-in", async () => {
    await setup([account({ kind: "api-key", label: "work key", last_error: "401 unauthorized" })]);
    expect(badge().textContent).toBe("Error");
  });

  it("shows no usage bars for an account that reports no usage", async () => {
    await setup([account()]);
    expect(row().querySelector(".account-gauges")).toBeNull();
  });

  it("shows the first two time windows as bars, with when they reset on hover", async () => {
    await setup([
      account({
        quota: quota(
          [
            { name: "5 hours", used: 42, resets_at: at(2 * HOUR + 5 * MINUTE) },
            { name: "Weekly", used: 4.5, resets_at: null },
            { name: "Monthly", used: 1, resets_at: null },
          ],
          [limit({ id: "credits", name: "Credits", used_percent: 80 })],
        ),
      }),
    ]);
    const gauges = Array.from(row().querySelectorAll(".account-gauges .gauge"));
    expect(gauges.map((g) => g.getAttribute("title"))).toEqual(["5 hours: 42%, resets in 2h 05m", "Weekly: 4.5%"]);
    expect(gauges.map((g) => g.querySelector(".tiny.muted")!.textContent)).toEqual(["5 hours", "Weekly"]);
    expect(gauges.map((g) => g.querySelector(".mono")!.textContent)).toEqual(["42%", "4.5%"]);
    expect(gauges.map((g) => g.querySelector("[role='img']")!.getAttribute("aria-label"))).toEqual(["42 percent used", "5 percent used"]);
  });

  it("leaves the other limits to the details when there is a single time window", async () => {
    await setup([account({ quota: quota([{ name: "Weekly", used: 4.5, resets_at: null }], [limit({ id: "credits", name: "Credits", used: 3, limit: 10 })]) })]);
    const gauges = () => Array.from(row().querySelectorAll(".account-gauges .gauge")).map((g) => g.getAttribute("title"));
    expect(gauges()).toEqual(["Weekly: 4.5%"]);
    expand();
    expect(Array.from(detail()!.querySelectorAll(".usage-line .mono")).map((n) => n.textContent)).toEqual(["4.5%", "3 of 10"]);
  });

  it("shows the other limits that have a share when there are no time windows", async () => {
    await setup([
      account({
        quota: quota(
          [],
          [
            limit({ id: "a", name: "Unlimited chat", unlimited: true }),
            limit({ id: "b", name: "Credits", used: 12.5, limit: 50, unit: "credits" }),
            limit({ id: "c", name: "Requests", remaining: 40 }),
            limit({ id: "d", name: "Tokens", used_percent: 9.96 }),
            limit({ id: "e", name: "Images", used_percent: 3 }),
          ],
        ),
      }),
    ]);
    const gauges = Array.from(row().querySelectorAll(".account-gauges .gauge"));
    expect(gauges.map((g) => g.getAttribute("title"))).toEqual(["Credits: 12.5 of 50 credits", "Tokens: 10%"]);
    expect(gauges.map((g) => g.querySelector(".mono")!.textContent)).toEqual(["25%", "10%"]);
  });

  it.each([
    [0, "ok", "0%"],
    [0.4, "ok", "3%"],
    [50, "ok", "50%"],
    [69.9, "ok", "69.9%"],
    [70, "warn", "70%"],
    [89.9, "warn", "89.9%"],
    [90, "err", "90%"],
    [100, "err", "100%"],
    [140, "err", "100%"],
  ])("draws a window that is %s%% used in the %s colour, %s wide", async (used, tone, width) => {
    await setup([account({ quota: quota([{ name: "5 hours", used, resets_at: null }]) })]);
    const fill = row().querySelector<HTMLElement>(".gauge-bar > span")!;
    expect(fill.className).toBe(tone);
    expect(fill.style.width).toBe(width);
  });
});

describe("FuseboxAccounts: an account's details", () => {
  it("keeps the details closed until the row is clicked", async () => {
    await setup();
    expect(detail()).toBeNull();
    expect(rowButton().getAttribute("aria-expanded")).toBe("false");
    expand();
    expect(detail()).not.toBeNull();
    expect(rowButton().getAttribute("aria-expanded")).toBe("true");
    expect(row().classList.contains("open")).toBe(true);
  });

  it("closes the details on a second click", async () => {
    await setup();
    expand();
    expand();
    expect(detail()).toBeNull();
    expect(row().classList.contains("open")).toBe(false);
  });

  it("shows the details of one account at a time", async () => {
    await setup([account({ id: "1" }), account({ id: "2", label: "bob@example.com" })]);
    expand(0);
    expand(1);
    expect(detail(0)).toBeNull();
    expect(detail(1)).not.toBeNull();
    expect(rows().map((r) => r.querySelector(".account-row")!.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
  });

  it("asks the proxy nothing for opening and closing", async () => {
    await setup();
    expand();
    expand();
    expect(calls).toHaveLength(1);
  });

  it("shows the account's last error with other people's addresses shortened", async () => {
    await setup([account({ last_error: "quota exceeded for carol@example.org on gpt-5" })]);
    expand();
    expect(detail()!.querySelector(".account-error")!.textContent).toBe("quota exceeded for ca…@… on gpt-5");
  });

  it("shows the last error as the proxy wrote it when names are asked for", async () => {
    await setup([account({ last_error: "quota exceeded for carol@example.org on gpt-5" })], { showNames: true });
    expand();
    expect(detail()!.querySelector(".account-error")!.textContent).toBe("quota exceeded for carol@example.org on gpt-5");
  });

  it("shows no error box for an account without an error", async () => {
    await setup();
    expand();
    expect(detail()!.querySelector(".account-error")).toBeNull();
    expect(note()).toBeNull();
  });

  it("lists everything the account reports about its usage, bars only where a share is known", async () => {
    await setup([
      account({
        quota: quota(
          [{ name: "5 hours", used: 42, resets_at: at(2 * HOUR) }],
          [
            limit({ id: "a", name: "Unlimited chat", unlimited: true, resets_at: at(DAY) }),
            limit({ id: "b", name: "Credits", used: 12.5, limit: 50, unit: "credits" }),
            limit({ id: "c", name: "Requests", remaining: 40, unit: "requests" }),
            limit({ id: "d", name: "Tokens", used_percent: 9.96 }),
            limit({ id: "e", name: "Bare", remaining: 7 }),
            limit({ id: "f", name: "Says nothing" }),
            limit({ id: "g", name: "No ceiling", used: 3, limit: 0 }),
          ],
        ),
      }),
    ]);
    expand();
    const lines = Array.from(detail()!.querySelectorAll(".usage-line")).map((line) => ({
      name: line.querySelector(".usage-name .ellipsis")!.textContent,
      resets: line.querySelector(".usage-name .tiny")?.textContent ?? null,
      bar: line.querySelector("[role='img']")?.getAttribute("aria-label") ?? null,
      text: line.querySelector(".mono")!.textContent,
    }));
    expect(lines).toEqual([
      { name: "5 hours", resets: "resets in 2h 00m", bar: "42 percent used", text: "42%" },
      { name: "Unlimited chat", resets: "resets in 1d 0h", bar: null, text: "unlimited" },
      { name: "Credits", resets: null, bar: "25 percent used", text: "12.5 of 50 credits" },
      { name: "Requests", resets: null, bar: null, text: "40 requests left" },
      { name: "Tokens", resets: null, bar: "10 percent used", text: "10%" },
      { name: "Bare", resets: null, bar: null, text: "7 left" },
    ]);
  });

  it("says nothing of a reset that is already past", async () => {
    await setup([account({ quota: quota([{ name: "5 hours", used: 42, resets_at: at(-MINUTE) }]) })]);
    expand();
    expect(detail()!.querySelector(".usage-name .tiny")).toBeNull();
    expect(row().querySelector(".account-gauges .gauge")!.getAttribute("title")).toBe("5 hours: 42%");
  });

  it("shows no usage section for an account that reports none", async () => {
    await setup();
    expand();
    expect(detail()!.querySelector(".account-usage")).toBeNull();
  });

  it("says how many requests the account has served, and how many failed", async () => {
    await setup([account({ id: "1", counters: { requests: 128, failures: 3 } }), account({ id: "2", counters: { requests: 5, failures: 0 } })]);
    expand(0);
    expect(facts(0).Requests.textContent).toBe("128 since the proxy started · 3 failed");
    expect(facts(0).Requests.querySelector(".minus")!.textContent).toBe(" · 3 failed");
    expand(1);
    expect(facts(1).Requests.textContent).toBe("5 since the proxy started");
  });

  it("says when the account was last used", async () => {
    await setup([account({ id: "1", last_used: at(-12 * MINUTE) }), account({ id: "2", last_used: at(-(2 * DAY + 3 * HOUR)) }), account({ id: "3" })]);
    expand(0);
    expect(facts(0)["Last used"].textContent).toBe("12m ago");
    expand(1);
    expect(facts(1)["Last used"].textContent).toBe("2d 3h ago");
    expand(2);
    expect(facts(2)["Last used"].textContent).toBe("not since the proxy started");
  });

  it("says how long a saved sign-in is still valid", async () => {
    await setup([account({ expires_at: at(3 * DAY + 4 * HOUR) })]);
    expand();
    expect(facts()["Sign-in"].textContent).toBe("sign-in valid 3d 4h");
  });

  it("says when a saved sign-in has expired", async () => {
    await setup([account({ expires_at: at(-HOUR) })]);
    expand();
    expect(facts()["Sign-in"].textContent).toBe("sign-in expired");
  });

  it("has no sign-in line for an API key, nor for a sign-in without an expiry", async () => {
    await setup([account({ id: "1", kind: "api-key", label: "work key", expires_at: at(DAY) }), account({ id: "2", expires_at: null })]);
    expand(0);
    expect(Object.keys(facts(0))).toEqual(["Requests", "Last used", "Priority"]);
    expand(1);
    expect(Object.keys(facts(1))).toEqual(["Requests", "Last used", "Priority"]);
  });

  it("shows the account's priority in a number field", async () => {
    await setup([account({ priority: 7 })]);
    expand();
    expect(priority().value).toBe("7");
    expect(priority().getAttribute("type")).toBe("number");
    expect(priority().getAttribute("title")).toBe("Accounts with a higher priority take new sessions first");
  });
});

describe("FuseboxAccounts: which actions an account has", () => {
  it("offers everything for a ChatGPT sign-in", async () => {
    await setup([account({ provider: "codex", kind: "oauth" })]);
    expand();
    expect(actionNames()).toEqual(["Disable", "Refresh sign-in", "Refresh usage", "Test", "Remove"]);
  });

  it.each(["codex", "claude", "meta", "kiro"])("offers to read the usage of a %s sign-in again", async (provider) => {
    await setup([account({ provider })]);
    expand();
    expect(actionNames()).toContain("Refresh usage");
  });

  it.each(["gemini", "antigravity", "xai"])("has no usage to read again for a %s sign-in", async (provider) => {
    await setup([account({ provider })]);
    expand();
    expect(actionNames()).toEqual(["Disable", "Refresh sign-in", "Test", "Remove"]);
  });

  it("has no sign-in to refresh for an API key", async () => {
    await setup([account({ provider: "codex", kind: "api-key", label: "work key" })]);
    expand();
    expect(actionNames()).toEqual(["Disable", "Test", "Remove"]);
  });

  it("offers to clear an error only when the proxy named it", async () => {
    await setup([account({ id: "1", last_error: "upstream 500", last_error_id: "err-7" }), account({ id: "2", last_error: "upstream 500", last_error_id: null })]);
    expand(0);
    expect(actionNames(0)).toContain("Clear the error");
    expand(1);
    expect(actionNames(1)).not.toContain("Clear the error");
  });

  it("offers to enable a disabled account, and not to test it", async () => {
    await setup([account({ disabled: true })]);
    expand();
    expect(actionNames()[0]).toBe("Enable");
    expect(action("Test").disabled).toBe(true);
    expect(action("Enable").disabled).toBe(false);
    expect(action("Remove").disabled).toBe(false);
  });

  it("says what a test costs and what removing deletes", async () => {
    await setup([account({ id: "1" }), account({ id: "2", kind: "api-key", label: "work key" })]);
    expand(0);
    expect(action("Test", 0).getAttribute("title")).toBe("Sends one tiny real request on the account's cheapest model. It uses a little quota.");
    expect(action("Remove", 0).getAttribute("title")).toBe("Deletes the saved sign-in from the proxy");
    expand(1);
    expect(action("Remove", 1).getAttribute("title")).toBe("Deletes the key from the proxy's config");
  });
});

describe("FuseboxAccounts: actions", () => {
  it("takes an account out of rotation", async () => {
    await setup();
    expand();
    await run("Disable");
    expect(actions()).toEqual([{ method: "POST", path: "accounts/acc-1/toggle", body: { disabled: true } }]);
    expect(note()!.textContent).toBe("Out of rotation.");
    expect(note()!.className).toBe("account-note");
    // The list was read again: the row shows what the proxy now says.
    expect(lists()).toBe(2);
    expect(badge().textContent).toBe("Disabled");
    expect(actionNames()[0]).toBe("Enable");
  });

  it("puts a disabled account back in rotation", async () => {
    await setup([account({ disabled: true })]);
    expand();
    await run("Enable");
    expect(actions()).toEqual([{ method: "POST", path: "accounts/acc-1/toggle", body: { disabled: false } }]);
    expect(note()!.textContent).toBe("Back in rotation.");
    expect(badge().textContent).toBe("Ready");
  });

  it("sends an action as one curl call, with the account in the path and the change as the body", async () => {
    await setup();
    expand();
    await run("Disable");
    const [, params] = request.mock.calls[1] as [string, { command: string[] }];
    expect(params).toEqual({
      command: shCommand(params.command[2], "proxy", "http://127.0.0.1:8317", "POST", "accounts/acc-1/toggle", '{"disabled":true}'),
      timeoutMs: 40000,
      outputBytesCap: 400_000,
      sandboxPolicy: { type: "dangerFullAccess" },
    });
  });

  it("escapes an account id that has an address, a slash or a space in it", async () => {
    await setup([account({ id: "codex:alice@example.com/tài khoản 1" })]);
    expand();
    await run("Disable");
    expect(actions()[0].path).toBe(`accounts/${encodeURIComponent("codex:alice@example.com/tài khoản 1")}/toggle`);
    expect(actions()[0].path).not.toContain("@");
    expect(actions()[0].path.split("/")).toHaveLength(3);
    expect(badge().textContent).toBe("Disabled");
  });

  it("renews a saved sign-in", async () => {
    await setup();
    expand();
    await run("Refresh sign-in");
    expect(actions()).toEqual([{ method: "POST", path: "accounts/acc-1/refresh", body: undefined }]);
    expect(note()!.textContent).toBe("Sign-in renewed.");
    expect(action("Refresh sign-in").getAttribute("title")).toBe("Renew the saved sign-in and read the usage again");
  });

  it("reads an account's usage again", async () => {
    await setup();
    expand();
    await run("Refresh usage");
    expect(actions()).toEqual([{ method: "POST", path: "accounts/acc-1/quota/refresh", body: undefined }]);
    expect(note()!.textContent).toBe("Usage read again.");
  });

  it("tests an account and says which model answered, and how fast", async () => {
    await setup();
    expand();
    await run("Test");
    expect(actions()).toEqual([{ method: "POST", path: "accounts/acc-1/test", body: undefined }]);
    expect(note()!.textContent).toBe("gpt-5-mini answered in 420 ms.");
    expect(note()!.classList.contains("bad")).toBe(false);
  });

  it("says why a test failed", async () => {
    testResult = { ok: false, status: 429, model: "gpt-5-mini", ms: 80, reply: "", error: "quota exceeded" };
    await setup();
    expand();
    await run("Test");
    expect(note()!.textContent).toBe("gpt-5-mini: quota exceeded");
    expect(note()!.className).toBe("account-note bad");
  });

  it("names the status of a failed test that gave no reason", async () => {
    testResult = { ok: false, status: 503, model: "claude-haiku", ms: 80, reply: "", error: null };
    await setup();
    expand();
    await run("Test");
    expect(note()!.textContent).toBe("claude-haiku: answered 503");
  });

  it("clears the error it shows, naming it so that a newer one is not wiped", async () => {
    await setup([account({ last_error: "upstream 500", last_error_id: "err-7" })]);
    expand();
    await run("Clear the error");
    expect(actions()).toEqual([{ method: "POST", path: "accounts/acc-1/error/clear", body: { error_id: "err-7" } }]);
    expect(note()!.textContent).toBe("Error cleared.");
    expect(detail()!.querySelector(".account-error")).toBeNull();
    expect(badge().textContent).toBe("Ready");
    expect(actionNames()).not.toContain("Clear the error");
  });

  it("shows what is running on the account and locks its controls meanwhile", async () => {
    await setup();
    expand();
    const slow = deferred<CommandExecResponse>();
    override = (call) => (call.path.endsWith("/toggle") ? slow.promise : undefined);
    fireEvent.click(action("Disable"));
    expect(badge().textContent).toBe("Disabling…");
    expect(Array.from(detail()!.querySelectorAll<HTMLButtonElement>(".account-actions button")).map((b) => b.disabled)).toEqual([true, true, true, true, true]);
    expect(priority().disabled).toBe(true);
    // The row itself can still be closed.
    expect(rowButton().disabled).toBe(false);
    await act(async () => {
      slow.resolve(answer({ ok: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(badge().textContent).toBe("Ready");
    expect(action("Disable").disabled).toBe(false);
    expect(priority().disabled).toBe(false);
  });

  it.each([
    ["Disable", "Disabling…"],
    ["Refresh sign-in", "Refreshing…"],
    ["Refresh usage", "Reading usage…"],
    ["Test", "Testing…"],
    ["Clear the error", "Clearing…"],
  ])("says %s is under way as %s", async (name, doing) => {
    await setup([account({ last_error: "upstream 500", last_error_id: "err-7" })]);
    expand();
    override = (call) => (call.method === "POST" ? new Promise(() => {}) : undefined);
    fireEvent.click(action(name));
    expect(badge().textContent).toBe(doing);
  });

  it("leaves the other accounts free while one is busy", async () => {
    await setup([account({ id: "1" }), account({ id: "2", label: "bob@example.com" })]);
    expand(0);
    override = (call) => (call.method === "POST" ? new Promise(() => {}) : undefined);
    fireEvent.click(action("Disable", 0));
    expand(1);
    expect(badge(0).textContent).toBe("Disabling…");
    expect(badge(1).textContent).toBe("Ready");
    expect(action("Disable", 1).disabled).toBe(false);
  });

  it("shows what the proxy said when it refuses, and reads the list again all the same", async () => {
    await setup();
    expand();
    override = (call) => (call.method === "POST" ? answer({ error: "account is locked by another client" }, 423) : undefined);
    await run("Disable");
    expect(note()!.textContent).toBe("account is locked by another client");
    expect(note()!.className).toBe("account-note bad");
    expect(lists()).toBe(2);
    expect(badge().textContent).toBe("Ready");
    expect(action("Disable").disabled).toBe(false);
  });

  it("shortens other people's addresses in what the proxy said", async () => {
    await setup();
    expand();
    override = (call) => (call.method === "POST" ? answer({ error: "dave@example.net already holds this seat" }, 409) : undefined);
    await run("Refresh sign-in");
    expect(note()!.textContent).toBe("da…@… already holds this seat");
  });

  it("shows what the proxy said in full when names are asked for", async () => {
    await setup([account()], { showNames: true });
    expand();
    override = (call) => (call.method === "POST" ? answer({ error: "dave@example.net already holds this seat" }, 409) : undefined);
    await run("Refresh sign-in");
    expect(note()!.textContent).toBe("dave@example.net already holds this seat");
  });

  it("shows the reason when the request itself fails", async () => {
    await setup();
    expand();
    override = (call) => {
      if (call.method === "POST") throw new Error("app-server is not running");
      return undefined;
    };
    await run("Test");
    expect(note()!.textContent).toBe("app-server is not running");
    expect(note()!.classList.contains("bad")).toBe(true);
  });

  it("keeps the outcome with its account", async () => {
    await setup([account({ id: "1" }), account({ id: "2", label: "bob@example.com" })]);
    expand(0);
    await run("Test", 0);
    expand(1);
    expect(note(1)).toBeNull();
    expand(0);
    expect(note(0)!.textContent).toBe("gpt-5-mini answered in 420 ms.");
  });

  it("replaces the outcome of the action before", async () => {
    await setup();
    expand();
    await run("Test");
    await run("Disable");
    expect(detail()!.querySelectorAll(".account-note")).toHaveLength(1);
    expect(note()!.textContent).toBe("Out of rotation.");
  });
});

describe("FuseboxAccounts: priority", () => {
  const commit = async (text: string) => {
    fireEvent.change(priority(), { target: { value: text } });
    fireEvent.blur(priority());
    await settle();
  };

  it("saves a new priority when the field is left", async () => {
    await setup([account({ priority: 1 })]);
    expand();
    await commit("5");
    expect(actions()).toEqual([{ method: "POST", path: "accounts/acc-1/priority", body: { priority: 5 } }]);
    expect(note()!.textContent).toBe("Priority set to 5.");
    expect(priority().value).toBe("5");
  });

  it("saves with Enter", async () => {
    await setup([account({ priority: 1 })]);
    expand();
    priority().focus();
    fireEvent.change(priority(), { target: { value: "9" } });
    fireEvent.keyDown(priority(), { key: "Enter" });
    await settle();
    expect(actions()).toEqual([{ method: "POST", path: "accounts/acc-1/priority", body: { priority: 9 } }]);
    expect(document.activeElement).not.toBe(priority());
  });

  it("does not save on any other key", async () => {
    await setup([account({ priority: 1 })]);
    expand();
    priority().focus();
    fireEvent.change(priority(), { target: { value: "9" } });
    fireEvent.keyDown(priority(), { key: "Tab" });
    await settle();
    expect(actions()).toEqual([]);
    expect(document.activeElement).toBe(priority());
  });

  it("sends nothing when the field is left as it was", async () => {
    await setup([account({ priority: 4 })]);
    expand();
    fireEvent.blur(priority());
    await commit("4");
    expect(actions()).toEqual([]);
    expect(note()).toBeNull();
  });

  it("accepts a negative priority", async () => {
    await setup([account({ priority: 0 })]);
    expand();
    await commit("-3");
    expect(actions()[0].body).toEqual({ priority: -3 });
    expect(note()!.textContent).toBe("Priority set to -3.");
  });

  it("cuts a decimal down to its whole part", async () => {
    await setup([account({ priority: 0 })]);
    expand();
    await commit("2.9");
    expect(actions()[0].body).toEqual({ priority: 2 });
  });

  it("says Saving on the row while the priority is being saved", async () => {
    await setup([account({ priority: 1 })]);
    expand();
    override = (call) => (call.method === "POST" ? new Promise(() => {}) : undefined);
    fireEvent.change(priority(), { target: { value: "2" } });
    fireEvent.blur(priority());
    expect(badge().textContent).toBe("Saving…");
  });

  it("says why when the proxy refuses a priority, and leaves the proxy's own as it was", async () => {
    await setup([account({ priority: 1 })]);
    expand();
    override = (call) => (call.method === "POST" ? answer({ error: "priority must be between -100 and 100" }, 400) : undefined);
    await commit("5000");
    expect(note()!.textContent).toBe("priority must be between -100 and 100");
    expect(note()!.classList.contains("bad")).toBe(true);
    expect(server[0].priority).toBe(1);
  });

  it("puts the field back to the proxy's priority when the proxy refuses the new one", async () => {
    await setup([account({ priority: 1 })]);
    expand();
    override = (call) => (call.method === "POST" ? answer({ error: "priority must be between -100 and 100" }, 400) : undefined);
    await commit("5000");
    expect(priority().value).toBe("1");
    expect(note()!.classList.contains("bad")).toBe(true);
  });

  it("does not turn an emptied field into priority 0: it sends nothing and shows the priority again", async () => {
    await setup([account({ priority: 7 })]);
    expand();
    await commit("");
    expect(actions()).toEqual([]);
    expect(note()).toBeNull();
    expect(priority().value).toBe("7");
  });

  it("still saves a zero that was typed", async () => {
    await setup([account({ priority: 7 })]);
    expand();
    await commit("0");
    expect(actions()).toEqual([{ method: "POST", path: "accounts/acc-1/priority", body: { priority: 0 } }]);
  });

  it("shows a priority that was changed elsewhere", async () => {
    await setup([account({ priority: 1 })]);
    expand();
    server = [account({ priority: 8 })];
    await wait(15_000);
    expect(priority().value).toBe("8");
  });
});

describe("FuseboxAccounts: removing an account", () => {
  it("asks for a second click before removing", async () => {
    await setup();
    expand();
    fireEvent.click(action("Remove"));
    await settle();
    expect(action("Click again to remove").classList.contains("danger")).toBe(true);
    expect(actions()).toEqual([]);
    expect(names()).toEqual(["al…@…"]);
  });

  it("removes the account on the second click and takes it off the list", async () => {
    await setup([account({ id: "1" }), account({ id: "2", label: "bob@example.com" })]);
    expand(0);
    fireEvent.click(action("Remove", 0));
    fireEvent.click(action("Click again to remove", 0));
    await settle();
    expect(actions()).toEqual([{ method: "DELETE", path: "accounts/1", body: undefined }]);
    expect(names()).toEqual(["bo…@…"]);
    expect(tally()).toEqual(["1 account", "1 ready"]);
    expect(document.querySelector(".account-detail")).toBeNull();
  });

  it("sends the removal without a body", async () => {
    await setup();
    expand();
    fireEvent.click(action("Remove"));
    fireEvent.click(action("Click again to remove"));
    await settle();
    const [, params] = request.mock.calls[1] as [string, { command: string[] }];
    expect(params.command).toEqual(shCommand(params.command[2], "proxy", "http://127.0.0.1:8317", "DELETE", "accounts/acc-1", ""));
  });

  it("forgets the first click after four seconds", async () => {
    await setup();
    expand();
    fireEvent.click(action("Remove"));
    await wait(3_999);
    expect(actionNames().slice(-1)[0]).toBe("Click again to remove");
    await wait(1);
    expect(actionNames().slice(-1)[0]).toBe("Remove");
    // The next click is a first click again.
    fireEvent.click(action("Remove"));
    await settle();
    expect(actions()).toEqual([]);
  });

  it("gives a second account its own four seconds when the first was left armed", async () => {
    await setup([account({ id: "1" }), account({ id: "2", label: "bob@example.com" })]);
    expand(0);
    fireEvent.click(action("Remove", 0));
    await wait(2_000);
    expand(1);
    fireEvent.click(action("Remove", 1));
    // The first account's four seconds run out here: the second stays armed.
    await wait(2_000);
    expect(actionNames(1).slice(-1)[0]).toBe("Click again to remove");
    expand(0);
    expect(actionNames(0).slice(-1)[0]).toBe("Remove");
    await wait(2_000);
    expand(1);
    expect(actionNames(1).slice(-1)[0]).toBe("Remove");
    expect(actions()).toEqual([]);
  });

  it("closes the details and says Removing on the row while it is under way", async () => {
    await setup();
    expand();
    override = (call) => (call.method === "DELETE" ? new Promise(() => {}) : undefined);
    fireEvent.click(action("Remove"));
    fireEvent.click(action("Click again to remove"));
    expect(detail()).toBeNull();
    expect(badge().textContent).toBe("Removing…");
  });

  it("keeps the account and says why when the proxy refuses", async () => {
    await setup();
    expand();
    override = (call) => (call.method === "DELETE" ? answer({ error: "the last account cannot be removed" }, 409) : undefined);
    fireEvent.click(action("Remove"));
    fireEvent.click(action("Click again to remove"));
    await settle();
    expect(names()).toEqual(["al…@…"]);
    expect(badge().textContent).toBe("Ready");
    expand();
    expect(note()!.textContent).toBe("the last account cannot be removed");
    expect(note()!.classList.contains("bad")).toBe(true);
    expect(actionNames().slice(-1)[0]).toBe("Remove");
  });
});
