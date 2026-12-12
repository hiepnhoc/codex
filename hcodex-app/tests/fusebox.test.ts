import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

import {
  FuseboxError,
  accountState,
  listAccounts,
  loadSettings,
  pick,
  removeAccount,
  saveSettings,
  setAccountDisabled,
  settingsOf,
  type Account,
} from "../src/lib/fusebox";
import { DEFAULT_PROXIES } from "../src/lib/proxies";
import { rpc } from "../src/lib/rpc";

const request = vi.mocked(rpc.request);
const FUSEBOX = DEFAULT_PROXIES[0];

const NOW = Date.parse("2026-12-10T08:00:00Z");
const at = (msFromNow: number) => new Date(NOW + msFromNow).toISOString();
const HOUR = 3_600_000;

const account = (over: Partial<Account> = {}): Account => ({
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
  plan: null,
  windows: [],
  limits: [],
  requests: 0,
  failures: 0,
  models: 0,
  ...over,
});

describe("accountState", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is Ready for an account with no cooldown and no error", () => {
    expect(accountState(account(), NOW)).toEqual({ tone: "ok", word: "Ready" });
  });

  it("is Disabled before anything else", () => {
    const a = account({ disabled: true, cooldowns: { "*": at(HOUR) }, last_error: "invalid_grant" });
    expect(accountState(a, NOW)).toEqual({ tone: "off", word: "Disabled" });
  });

  it("is Cooling until the whole account's cooldown ends, with no model named", () => {
    const state = accountState(account({ cooldowns: { "*": at(HOUR) } }), NOW);
    expect(state).toEqual({ tone: "warn", word: "Cooling", until: at(HOUR) });
    expect(state.model).toBeUndefined();
  });

  it("names the model when only one model cools", () => {
    expect(accountState(account({ cooldowns: { "gpt-5": at(HOUR) } }), NOW)).toEqual({ tone: "warn", word: "Cooling", until: at(HOUR), model: "gpt-5" });
  });

  it("shows the model that is out for longest when several cool", () => {
    const a = account({ cooldowns: { "gpt-5": at(HOUR), "gpt-5-mini": at(3 * HOUR), o3: at(2 * HOUR) } });
    expect(accountState(a, NOW)).toMatchObject({ model: "gpt-5-mini", until: at(3 * HOUR) });
  });

  it("shows the whole account's cooldown rather than a longer one of a single model", () => {
    const a = account({ cooldowns: { "gpt-5": at(5 * HOUR), "*": at(HOUR) } });
    const state = accountState(a, NOW);
    expect(state).toMatchObject({ word: "Cooling", until: at(HOUR) });
    expect(state.model).toBeUndefined();
  });

  it("ignores a cooldown that has ended, to the millisecond", () => {
    expect(accountState(account({ cooldowns: { "*": at(-HOUR) } }), NOW).word).toBe("Ready");
    expect(accountState(account({ cooldowns: { "*": at(0) } }), NOW).word).toBe("Ready");
    expect(accountState(account({ cooldowns: { "*": at(1) } }), NOW).word).toBe("Cooling");
  });

  it("ignores a cooldown whose time cannot be read", () => {
    expect(accountState(account({ cooldowns: { "*": "soon" } }), NOW).word).toBe("Ready");
  });

  it("skips an ended cooldown and shows the one still running", () => {
    const a = account({ cooldowns: { "*": at(-1), "gpt-5": at(HOUR) } });
    expect(accountState(a, NOW)).toMatchObject({ word: "Cooling", model: "gpt-5" });
  });

  it("is Out of credit, an error, when the cooldown is for credit", () => {
    const whole = account({ cooldowns: { "*": at(HOUR) }, cooldown_kinds: { "*": "credit" } });
    expect(accountState(whole, NOW)).toEqual({ tone: "err", word: "Out of credit", until: at(HOUR) });
    const one = account({ cooldowns: { "claude-opus": at(HOUR) }, cooldown_kinds: { "claude-opus": "credit" } });
    expect(accountState(one, NOW)).toEqual({ tone: "err", word: "Out of credit", until: at(HOUR), model: "claude-opus" });
  });

  it("is Quota used up until the reset when the whole account is out of quota", () => {
    const a = account({ cooldowns: { "*": at(48 * HOUR) }, cooldown_kinds: { "*": "quota" } });
    expect(accountState(a, NOW)).toEqual({ tone: "warn", word: "Quota used up", until: at(48 * HOUR) });
  });

  it("gives no reset time for a used-up quota whose reset is a guess", () => {
    const a = account({ cooldowns: { "*": at(48 * HOUR) }, cooldown_kinds: { "*": "quota" }, quota_reset_unknown: true });
    const state = accountState(a, NOW);
    expect(state.word).toBe("Quota used up");
    expect(state.until).toBeUndefined();
  });

  it("is Cooling, not Quota used up, when only one model is out of quota", () => {
    const a = account({ cooldowns: { "gpt-5": at(HOUR) }, cooldown_kinds: { "gpt-5": "quota" } });
    expect(accountState(a, NOW)).toEqual({ tone: "warn", word: "Cooling", until: at(HOUR), model: "gpt-5" });
  });

  it("shows a running cooldown rather than the last error", () => {
    const a = account({ cooldowns: { "*": at(HOUR) }, last_error: "429 Too Many Requests" });
    expect(accountState(a, NOW).word).toBe("Cooling");
  });

  it("is Sign-in expired when a sign-in account's error says the saved sign-in was refused", () => {
    for (const error of [
      "invalid_grant",
      "The refresh token is no longer valid",
      "Please sign in again",
      "re-authenticate to continue",
      "reauthentication required",
      "HTTP 401 Unauthorized",
      "status 401",
      "Token has expired",
      "token expired",
      "expired token",
      "access was revoked",
      "unauthorised client",
    ]) {
      expect(accountState(account({ last_error: error }), NOW), error).toEqual({ tone: "err", word: "Sign-in expired", signIn: true });
    }
  });

  it("is a plain Error for the same message on an API key, which has no sign-in to renew", () => {
    const a = account({ kind: "api-key", last_error: "HTTP 401 Unauthorized" });
    expect(accountState(a, NOW)).toEqual({ tone: "err", word: "Error", signIn: false });
  });

  it("is a plain Error for an error that is not about the sign-in", () => {
    for (const error of ["upstream answered 500", "connect ECONNREFUSED 127.0.0.1:4010", "request 14012 timed out"]) {
      expect(accountState(account({ last_error: error }), NOW), error).toEqual({ tone: "err", word: "Error", signIn: false });
    }
  });

  it("measures cooldowns against the clock when no time is given", () => {
    vi.useFakeTimers();
    const a = account({ cooldowns: { "*": at(HOUR) } });
    vi.setSystemTime(NOW);
    expect(accountState(a).word).toBe("Cooling");
    vi.setSystemTime(NOW + HOUR);
    expect(accountState(a).word).toBe("Ready");
  });
});

describe("pick", () => {
  it("keeps the settings the page edits, whatever their type of switch, number or choice", () => {
    expect(pick({ routing: "round-robin", "request-retry": 3, "session-affinity": false, debug: true })).toEqual({
      routing: "round-robin",
      "request-retry": 3,
      "session-affinity": false,
      debug: true,
    });
  });

  it("keeps a zero, a false and an empty string: they are values, not missing", () => {
    expect(pick({ "five-hour-reserve-percent": 0, debug: false, "log-format": "" })).toEqual({ "five-hour-reserve-percent": 0, debug: false, "log-format": "" });
  });

  it("drops everything else of the config, secrets included", () => {
    expect(pick({ debug: true, port: 8317, "api-keys": ["sk-live-1"], "remote-management": { "secret-key": "hunter2" } })).toEqual({ debug: true });
  });

  it("drops a known setting whose value is not a string, number or boolean", () => {
    expect(pick({ routing: null, "request-retry": [3], debug: { on: true } })).toEqual({});
  });

  it("returns nothing for an empty or missing config", () => {
    expect(pick({})).toEqual({});
    expect(pick(undefined as unknown as Record<string, unknown>)).toEqual({});
  });
});

describe("settingsOf", () => {
  it("keeps revision and path, filters values and defaults, and renames restart_fields", () => {
    const settings = settingsOf({
      revision: "rev-7",
      path: "C:\\Users\\me\\.fusebox\\config.yaml",
      values: { debug: true, port: 8317 },
      defaults: { debug: false, port: 8317, routing: "least-used" },
      restart_fields: ["port"],
    });
    expect(settings).toEqual({
      revision: "rev-7",
      path: "C:\\Users\\me\\.fusebox\\config.yaml",
      values: { debug: true },
      defaults: { debug: false, routing: "least-used" },
      restartFields: ["port"],
    });
  });

  it("has no restart fields when the proxy names none", () => {
    expect(settingsOf({ revision: "r", path: "/p", values: {}, defaults: {} }).restartFields).toEqual([]);
  });
});

/** curl's output for a management API answer: the body, then the HTTP status on its own line. */
const answers = (status: number, body: unknown) => request.mockResolvedValue({ exitCode: 0, stdout: `${typeof body === "string" ? body : JSON.stringify(body)}\n${status}`, stderr: "" });
/** The positional arguments of the last curl script: base URL, method, path, body. */
const lastCall = () => (request.mock.lastCall as [string, { command: string[] }])[1].command.slice(-4);

describe("the management API calls", () => {
  it("fill in what an account does not report, so the page can show it", async () => {
    answers(200, [{ id: "a1", provider: "claude", label: "alice@example.com", kind: "oauth", disabled: false, last_used: null, expires_at: null }]);
    await expect(listAccounts(FUSEBOX)).resolves.toEqual([account({ id: "a1", provider: "claude" })]);
    expect(lastCall()).toEqual(["http://127.0.0.1:8317", "GET", "accounts", ""]);
  });

  it("flatten an account's quota, counters and model list", async () => {
    const window = { name: "5h", used: 42, resets_at: at(HOUR) };
    answers(200, [
      {
        ...account({ last_error: "" }),
        quota: { plan: "pro", windows: [window], limits: [] },
        counters: { requests: 120, failures: 3 },
        models: ["gpt-5", "gpt-5-mini"],
      },
    ]);
    const [a] = await listAccounts(FUSEBOX);
    expect(a).toMatchObject({ plan: "pro", windows: [window], requests: 120, failures: 3, models: 2, last_error: null });
  });

  it("call the proxy at its address without a trailing slash", async () => {
    answers(200, []);
    await listAccounts({ ...FUSEBOX, url: "http://127.0.0.1:9000//" });
    expect(lastCall()[0]).toBe("http://127.0.0.1:9000");
  });

  it("escape an account id in the path and send the body as JSON", async () => {
    answers(200, {});
    await setAccountDisabled(FUSEBOX, "team/alice smith", true);
    expect(lastCall()).toEqual(["http://127.0.0.1:8317", "POST", "accounts/team%2Falice%20smith/toggle", '{"disabled":true}']);
    await removeAccount(FUSEBOX, "a1");
    expect(lastCall()).toEqual(["http://127.0.0.1:8317", "DELETE", "accounts/a1", ""]);
  });

  it("fail with status 0 and curl's reason when the proxy cannot be reached", async () => {
    request.mockResolvedValue({ exitCode: 7, stdout: "", stderr: "curl: (7) Failed to connect to 127.0.0.1 port 8317\n" });
    const error = await listAccounts(FUSEBOX).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FuseboxError);
    expect(error).toMatchObject({ status: 0, message: "Failed to connect to 127.0.0.1 port 8317" });
  });

  it("fail with a sentence of their own when curl gave no reason", async () => {
    request.mockResolvedValue({ exitCode: 28, stdout: "", stderr: "" });
    await expect(listAccounts(FUSEBOX)).rejects.toMatchObject({ status: 0, message: "Fusebox does not answer at http://127.0.0.1:8317." });
  });

  it("fail with the proxy's own error message and the HTTP status", async () => {
    answers(409, { error: "the config changed on disk; reload first" });
    await expect(loadSettings(FUSEBOX)).rejects.toMatchObject({ status: 409, message: "the config changed on disk; reload first" });
  });

  it("fail with the status when the answer is an error without a message, or not JSON", async () => {
    answers(500, { detail: "boom" });
    await expect(loadSettings(FUSEBOX)).rejects.toMatchObject({ status: 500, message: "Fusebox answered 500." });
    answers(502, "<html>\n<body>Bad Gateway</body>\n</html>");
    await expect(loadSettings(FUSEBOX)).rejects.toMatchObject({ status: 502, message: "Fusebox answered 502." });
  });

  it("read a JSON body that spans several lines", async () => {
    answers(200, JSON.stringify({ revision: "r1", path: "/etc/fusebox.yaml", values: { debug: true }, defaults: { debug: false } }, null, 2));
    await expect(loadSettings(FUSEBOX)).resolves.toMatchObject({ revision: "r1", values: { debug: true }, defaults: { debug: false } });
  });

  it("save only the settings the page edits, with the revision they were read at", async () => {
    answers(200, { revision: "r2", path: "/etc/fusebox.yaml", values: { debug: true }, defaults: {} });
    const saved = await saveSettings(FUSEBOX, "r1", { debug: true, port: 1, "api-keys": "sk-live-1" });
    const [, method, path, body] = lastCall();
    expect([method, path]).toEqual(["PATCH", "config/settings"]);
    expect(JSON.parse(body)).toEqual({ revision: "r1", changes: { debug: true } });
    expect(saved.revision).toBe("r2");
  });
});
