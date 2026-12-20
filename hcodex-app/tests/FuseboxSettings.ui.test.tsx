// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onAnyNotification: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));
vi.mock("../src/lib/open", () => ({ openExternal: vi.fn() }));

import { act, fireEvent, flush, render, screen } from "./dom";
import { FuseboxSettings } from "../src/components/FuseboxSettings";
import { SETTING_GROUPS, type RawSettings } from "../src/lib/fusebox";
import { openExternal } from "../src/lib/open";
import { shCommand } from "../src/lib/platform";
import { DEFAULT_PROXIES, type ProxyDef } from "../src/lib/proxies";
import { rpc } from "../src/lib/rpc";
import type { CommandExecResponse } from "../src/protocol/v2/CommandExecResponse";

const request = vi.mocked(rpc.request);
const open = vi.mocked(openExternal);
const FUSEBOX = DEFAULT_PROXIES[0];
const PATH = "/Users/me/.config/fusebox/config.yaml";

/** What the proxy's config says, as its API gives it: the page's settings and things the page must not show. */
const DEFAULTS: Record<string, unknown> = {
  routing: "least-used",
  "latency-routing": false,
  "five-hour-reserve-percent": 10,
  "session-affinity": true,
  "session-affinity-idle-seconds": 3600,
  "provider-session-idle-seconds": 900,
  "request-retry": 3,
  "first-token-timeout-seconds": 0,
  "codex-websockets": true,
  "claude-cloak": false,
  "claude-subscription-fast-mode": false,
  "banked-resets": false,
  debug: false,
  "log-format": "text",
  port: 8317,
  "api-keys": [],
};
const raw = (values: Record<string, unknown> = {}, over: Partial<RawSettings> = {}): RawSettings => ({
  revision: "rev-1",
  path: PATH,
  values: { ...DEFAULTS, "api-keys": ["test-key-0001"], "management-key": "test-key-0002", ...values },
  defaults: DEFAULTS,
  ...over,
});

/** One call of the management API, read back from the curl command line. */
type Call = { url: string; method: string; path: string; body: unknown };
const answer = (body: unknown, status = 200): CommandExecResponse => ({ exitCode: 0, stdout: `${typeof body === "string" ? body : JSON.stringify(body)}\n${status}`, stderr: "" });
const unreachable: CommandExecResponse = { exitCode: 7, stdout: "", stderr: "curl: (7) Failed to connect to 127.0.0.1 port 8317 after 0 ms: Couldn't connect to server\n" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The config file as the proxy holds it. A save changes it and gives it a new revision, like the real one. */
let server: RawSettings;
let calls: Call[];
/** Set by a test to answer one kind of call differently. */
let override: (call: Call) => CommandExecResponse | Promise<CommandExecResponse> | undefined;

function respond(call: Call): CommandExecResponse {
  if (call.method === "GET" && call.path === "config/settings") return answer(server);
  if (call.method === "PATCH" && call.path === "config/settings") {
    const { revision, changes } = call.body as { revision: string; changes: Record<string, unknown> };
    if (revision !== server.revision) return answer({ error: "The config file changed on disk. Reload and try again." }, 409);
    server = { ...server, revision: `rev-${Number(server.revision.slice(4)) + 1}`, values: { ...server.values, ...changes } };
    return answer(server);
  }
  return answer({ error: "not found" }, 404);
}

const settle = () => act(flush);

async function setup(def: ProxyDef = FUSEBOX) {
  const view = render(<FuseboxSettings def={def} />);
  await settle();
  return view;
}

const field = <T extends HTMLElement = HTMLElement>(key: string, id = "fusebox") => {
  const el = document.getElementById(`${id}-${key}`);
  if (!el) throw new Error(`no setting "${key}"`);
  return el as T;
};
const toggle = (key: string) => field<HTMLButtonElement>(key);
const number = (key: string) => field<HTMLInputElement>(key);
const choice = (key: string) => field<HTMLSelectElement>(key);
const settingRow = (key: string) => field(key).closest(".setting")!;
const changed = (key: string) => settingRow(key).classList.contains("changed");
const typeNumber = (key: string, text: string) => fireEvent.change(number(key), { target: { value: text } });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const saveButton = () => document.querySelector<HTMLButtonElement>(".settings-foot button.primary")!;
const errorLine = () => document.querySelector(".settings > .error")?.textContent ?? null;
const footPath = () => document.querySelector(".settings-path")!.textContent;
const saves = () => calls.filter((c) => c.method === "PATCH").map((c) => c.body);
const save = async () => {
  fireEvent.click(saveButton());
  await settle();
};

beforeEach(() => {
  server = raw();
  calls = [];
  override = () => undefined;
  request.mockImplementation((async (method: string, params: { command: string[] }) => {
    if (method !== "command/exec") throw new Error(`unexpected request ${method}`);
    const [url, verb, path, body] = params.command.slice(4);
    const call: Call = { url, method: verb, path, body: body ? JSON.parse(body) : undefined };
    calls.push(call);
    return (await override(call)) ?? respond(call);
  }) as typeof rpc.request);
});

describe("FuseboxSettings: reading the settings", () => {
  it("says it is loading until the proxy answers", async () => {
    const slow = deferred<CommandExecResponse>();
    override = () => slow.promise;
    render(<FuseboxSettings def={FUSEBOX} />);
    expect(document.querySelector(".muted.small")?.textContent).toBe("Loading settings…");
    expect(document.querySelector(".settings")).toBeNull();
    await act(async () => {
      slow.resolve(answer(server));
      await flush();
    });
    expect(document.querySelector(".settings")).not.toBeNull();
  });

  it("asks the proxy's own API with curl on the host, outside the sandbox", async () => {
    await setup();
    expect(request).toHaveBeenCalledTimes(1);
    const [method, params] = request.mock.calls[0] as [string, { command: string[] }];
    const script = params.command[2];
    expect(method).toBe("command/exec");
    expect(params).toEqual({
      command: shCommand(script, "proxy", "http://127.0.0.1:8317", "GET", "config/settings", ""),
      timeoutMs: 40000,
      outputBytesCap: 400_000,
      sandboxPolicy: { type: "dangerFullAccess" },
    });
    expect(script).toContain("curl -sS");
    // The address and the path are arguments of the script, never part of its text.
    expect(script).not.toContain("127.0.0.1");
    expect(script).toContain('"$1/api/$3"');
  });

  it("asks the address without the slash it may end with", async () => {
    await setup({ ...FUSEBOX, url: "http://127.0.0.1:8317/" });
    expect(calls).toEqual([{ url: "http://127.0.0.1:8317", method: "GET", path: "config/settings", body: undefined }]);
  });
});

describe("FuseboxSettings: what is shown", () => {
  it("shows the groups in order, each with its settings", async () => {
    await setup();
    expect(Array.from(document.querySelectorAll("legend")).map((l) => l.textContent)).toEqual(["Routing", "Requests", "Providers", "Logging"]);
    const shown = Array.from(document.querySelectorAll("fieldset")).map((f) => Array.from(f.querySelectorAll(".setting [id]")).map((el) => el.id.replace("fusebox-", "")));
    expect(shown).toEqual(SETTING_GROUPS.map((g) => g.settings.map((s) => s.key)));
  });

  it("names each setting and says what it does", async () => {
    await setup();
    const text = settingRow("session-affinity").querySelector("label")!;
    expect(text.getAttribute("for")).toBe("fusebox-session-affinity");
    expect(text.querySelectorAll(":scope > span")[0].textContent).toBe("Keep a session on one account");
    expect(text.querySelectorAll(":scope > span")[1].textContent).toBe("A coding session stays on the account it started on, which keeps prompt caching working.");
    expect(screen.getByLabelText(/^Keep a session on one account/)).toBe(toggle("session-affinity"));
  });

  it("shows a switch as on or off", async () => {
    await setup();
    expect(toggle("session-affinity").getAttribute("role")).toBe("switch");
    expect(toggle("session-affinity").getAttribute("aria-checked")).toBe("true");
    expect(toggle("session-affinity").classList.contains("on")).toBe(true);
    expect(toggle("debug").getAttribute("aria-checked")).toBe("false");
    expect(toggle("debug").classList.contains("on")).toBe(false);
  });

  it("shows a choice with every option in words, on the one in the config", async () => {
    server = raw({ routing: "smart-quota" });
    await setup();
    expect(choice("routing").value).toBe("smart-quota");
    expect(Array.from(choice("routing").options).map((o) => [o.value, o.textContent])).toEqual([
      ["least-used", "The account with most quota left"],
      ["smart-quota", "The earliest weekly renewal first"],
      ["round-robin", "Each account in turn"],
      ["fill-first", "One account until it is used up"],
    ]);
    expect(Array.from(choice("log-format").options).map((o) => o.textContent)).toEqual(["Text", "JSON"]);
  });

  it("shows a number with its unit and the range it may be in", async () => {
    await setup();
    expect(number("five-hour-reserve-percent").value).toBe("10");
    expect(number("five-hour-reserve-percent").getAttribute("title")).toBe("0 to 100");
    expect(number("five-hour-reserve-percent").getAttribute("inputmode")).toBe("numeric");
    expect(number("five-hour-reserve-percent").parentElement!.querySelector(".muted.tiny")?.textContent).toBe("%");
    expect(number("session-affinity-idle-seconds").getAttribute("title")).toBe("60 to 31536000");
    expect(number("session-affinity-idle-seconds").parentElement!.querySelector(".muted.tiny")?.textContent).toBe("s");
    // A count has no unit.
    expect(number("request-retry").parentElement!.querySelector(".muted.tiny")).toBeNull();
    expect(number("request-retry").getAttribute("aria-invalid")).toBe("false");
  });

  it("leaves out a setting this version of the proxy does not have", async () => {
    const { "banked-resets": _gone, "request-retry": _alsoGone, ...values } = raw().values;
    server = { ...raw(), values };
    await setup();
    expect(document.getElementById("fusebox-banked-resets")).toBeNull();
    expect(document.getElementById("fusebox-request-retry")).toBeNull();
    expect(document.getElementById("fusebox-claude-cloak")).not.toBeNull();
    expect(document.querySelectorAll(".setting")).toHaveLength(12);
  });

  it("shows nothing else of the config: no key, no port", async () => {
    const view = await setup();
    expect(view.container.textContent).not.toContain("test-key-");
    expect(view.container.innerHTML).not.toContain("test-key-");
    expect(view.container.innerHTML).not.toContain("8317");
    expect(document.querySelectorAll(".setting")).toHaveLength(14);
  });

  it("says which settings differ from the proxy's defaults, and what the default is", async () => {
    server = raw({ "request-retry": 5, debug: true, routing: "fill-first" });
    await setup();
    const mark = (key: string) => settingRow(key).querySelector("label .tiny.muted[title]");
    expect(mark("request-retry")?.textContent).toBe(" · changed from the default");
    expect(mark("request-retry")?.getAttribute("title")).toBe("Default: 3");
    expect(mark("debug")?.getAttribute("title")).toBe("Default: false");
    expect(mark("routing")?.getAttribute("title")).toBe("Default: least-used");
    expect(mark("session-affinity")).toBeNull();
    expect(document.querySelectorAll("label .tiny.muted[title]")).toHaveLength(3);
  });

  it("says where the settings are kept", async () => {
    await setup();
    expect(footPath()).toBe(`Kept in ${PATH}`);
    expect(document.querySelector(".settings-path")!.getAttribute("title")).toBe(PATH);
  });

  it("shows a Windows config path with spaces as it is", async () => {
    server = raw({}, { path: "C:\\Users\\Some User\\AppData\\Roaming\\fusebox\\cấu hình.yaml" });
    await setup();
    expect(footPath()).toBe("Kept in C:\\Users\\Some User\\AppData\\Roaming\\fusebox\\cấu hình.yaml");
  });

  it("has nothing to save or to discard at first", async () => {
    await setup();
    expect(saveButton().disabled).toBe(true);
    expect(saveButton().textContent).toBe("Save");
    expect(button("Discard").disabled).toBe(true);
    expect(document.querySelector(".setting.changed")).toBeNull();
    expect(errorLine()).toBeNull();
  });

  it("says nothing about a restart when nothing waits for one", async () => {
    await setup();
    expect(document.querySelector(".settings > .proxy-latest")).toBeNull();
  });

  it("names what only applies after the proxy restarts", async () => {
    server = raw({}, { restart_fields: ["port", "host"] });
    await setup();
    expect(document.querySelector(".settings > .proxy-latest")?.textContent).toBe("Restart the proxy to apply: port, host.");
  });

  it("names each control after the proxy it belongs to", async () => {
    await setup({ ...FUSEBOX, id: "office", name: "Office proxy" });
    expect(field("debug", "office").getAttribute("role")).toBe("switch");
    expect(document.getElementById("fusebox-debug")).toBeNull();
  });
});

describe("FuseboxSettings: editing", () => {
  it("flips a switch, marks its row and offers to save or discard", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    expect(toggle("debug").getAttribute("aria-checked")).toBe("true");
    expect(toggle("debug").classList.contains("on")).toBe(true);
    expect(changed("debug")).toBe(true);
    expect(saveButton().disabled).toBe(false);
    expect(button("Discard").disabled).toBe(false);
    // Nothing is sent until Save.
    expect(saves()).toEqual([]);
  });

  it("marks only the rows that were edited", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    expect(Array.from(document.querySelectorAll(".setting.changed [id]")).map((el) => el.id)).toEqual(["fusebox-debug"]);
  });

  it("has nothing to save once a switch is flipped back", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    fireEvent.click(toggle("debug"));
    expect(toggle("debug").getAttribute("aria-checked")).toBe("false");
    expect(changed("debug")).toBe(false);
    expect(saveButton().disabled).toBe(true);
    expect(button("Discard").disabled).toBe(true);
  });

  it("takes another option of a choice", async () => {
    await setup();
    fireEvent.change(choice("routing"), { target: { value: "round-robin" } });
    expect(choice("routing").value).toBe("round-robin");
    expect(changed("routing")).toBe(true);
    expect(saveButton().disabled).toBe(false);
  });

  it("takes a number in range", async () => {
    await setup();
    typeNumber("request-retry", "7");
    expect(number("request-retry").value).toBe("7");
    expect(number("request-retry").getAttribute("aria-invalid")).toBe("false");
    expect(changed("request-retry")).toBe(true);
    expect(saveButton().disabled).toBe(false);
  });

  it("has nothing to save when the number typed is the one in the config", async () => {
    await setup();
    typeNumber("request-retry", "7");
    typeNumber("request-retry", "3");
    expect(changed("request-retry")).toBe(false);
    expect(saveButton().disabled).toBe(true);
    expect(button("Discard").disabled).toBe(true);
  });

  it("hides the note about the default on a row that is being edited", async () => {
    server = raw({ "request-retry": 5 });
    await setup();
    typeNumber("request-retry", "6");
    expect(settingRow("request-retry").querySelector("label .tiny.muted[title]")).toBeNull();
    typeNumber("request-retry", "5");
    expect(settingRow("request-retry").querySelector("label .tiny.muted[title]")).not.toBeNull();
  });

  it.each([
    ["nothing", ""],
    ["letters", "abc"],
    ["a decimal", "1.5"],
    ["a negative number", "-1"],
    ["a number above the range", "11"],
    ["an exponent", "1e1"],
    ["a number with a unit", "5s"],
    ["digits with a space inside", "1 0"],
  ])("refuses %s in a number field and keeps what was typed", async (_name, text) => {
    await setup();
    typeNumber("request-retry", text);
    expect(number("request-retry").value).toBe(text);
    expect(number("request-retry").getAttribute("aria-invalid")).toBe("true");
    expect(number("request-retry").classList.contains("invalid")).toBe(true);
    expect(changed("request-retry")).toBe(true);
    expect(document.querySelector(".settings-foot .minus")?.textContent).toBe("A number is out of range.");
    expect(saveButton().disabled).toBe(true);
    expect(button("Discard").disabled).toBe(false);
  });

  it.each([
    ["five-hour-reserve-percent", "0", true],
    ["five-hour-reserve-percent", "100", true],
    ["five-hour-reserve-percent", "101", false],
    ["session-affinity-idle-seconds", "59", false],
    ["session-affinity-idle-seconds", "60", true],
    ["session-affinity-idle-seconds", "31536000", true],
    ["session-affinity-idle-seconds", "31536001", false],
    ["provider-session-idle-seconds", "0", false],
    ["provider-session-idle-seconds", "1", true],
    ["provider-session-idle-seconds", "86400", true],
    ["provider-session-idle-seconds", "86401", false],
    ["request-retry", "0", true],
    ["request-retry", "10", true],
    ["first-token-timeout-seconds", "86400", true],
    ["first-token-timeout-seconds", "86401", false],
  ])("for %s, %s is in range: %s", async (key, text, valid) => {
    await setup();
    typeNumber(key, text);
    expect(number(key).getAttribute("aria-invalid")).toBe(String(!valid));
    expect(saveButton().disabled).toBe(!valid);
    expect(document.querySelector(".settings-foot .minus") === null).toBe(valid);
  });

  it("says nothing is out of range once the number is corrected", async () => {
    await setup();
    typeNumber("request-retry", "99");
    typeNumber("request-retry", "9");
    expect(document.querySelector(".settings-foot .minus")).toBeNull();
    expect(number("request-retry").classList.contains("invalid")).toBe(false);
    expect(saveButton().disabled).toBe(false);
  });

  it("does not save the good edits while one number is out of range", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    typeNumber("request-retry", "99");
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(saveButton());
    await settle();
    expect(saves()).toEqual([]);
  });

  it("puts everything back with Discard", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    fireEvent.change(choice("routing"), { target: { value: "fill-first" } });
    typeNumber("request-retry", "nope");
    fireEvent.click(button("Discard"));
    expect(toggle("debug").getAttribute("aria-checked")).toBe("false");
    expect(choice("routing").value).toBe("least-used");
    expect(number("request-retry").value).toBe("3");
    expect(document.querySelector(".setting.changed")).toBeNull();
    expect(document.querySelector(".settings-foot .minus")).toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(button("Discard").disabled).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });
});

describe("FuseboxSettings: saving", () => {
  it("sends the revision it read and only the settings that changed, numbers as numbers", async () => {
    await setup();
    fireEvent.click(toggle("latency-routing"));
    fireEvent.change(choice("routing"), { target: { value: "round-robin" } });
    typeNumber("five-hour-reserve-percent", "25");
    // Edited and put back: not part of the save.
    fireEvent.click(toggle("debug"));
    fireEvent.click(toggle("debug"));
    await save();
    expect(calls[1]).toEqual({
      url: "http://127.0.0.1:8317",
      method: "PATCH",
      path: "config/settings",
      body: { revision: "rev-1", changes: { routing: "round-robin", "latency-routing": true, "five-hour-reserve-percent": 25 } },
    });
    expect(calls).toHaveLength(2);
  });

  it("sends the save as one curl call with the changes as its body", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    await save();
    const [, params] = request.mock.calls[1] as [string, { command: string[] }];
    expect(params).toEqual({
      command: shCommand(params.command[2], "proxy", "http://127.0.0.1:8317", "PATCH", "config/settings", JSON.stringify({ revision: "rev-1", changes: { debug: true } })),
      timeoutMs: 40000,
      outputBytesCap: 400_000,
      sandboxPolicy: { type: "dangerFullAccess" },
    });
  });

  it.each([
    ["with spaces around it", " 42 ", 42],
    ["with zeros in front", "007", 7],
    ["at the top of the range", "100", 100],
    ["of zero", "0", 0],
  ])("sends a number typed %s as the number", async (_name, text, value) => {
    await setup();
    typeNumber("five-hour-reserve-percent", text);
    await save();
    expect(saves()).toEqual([{ revision: "rev-1", changes: { "five-hour-reserve-percent": value } }]);
  });

  it("shows what the proxy now has and says where it was saved", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    typeNumber("request-retry", "5");
    await save();
    expect(toggle("debug").getAttribute("aria-checked")).toBe("true");
    expect(number("request-retry").value).toBe("5");
    expect(footPath()).toBe(`Saved to ${PATH}`);
    expect(document.querySelector(".setting.changed")).toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(button("Discard").disabled).toBe(true);
    // What was saved now differs from the default, and says so.
    expect(settingRow("request-retry").querySelector("label .tiny.muted[title]")?.getAttribute("title")).toBe("Default: 3");
  });

  it("shows the values the proxy answered with, also where it adjusted one", async () => {
    await setup();
    typeNumber("request-retry", "9");
    override = (call) => (call.method === "PATCH" ? answer({ ...server, revision: "rev-2", values: { ...server.values, "request-retry": 8 } }) : undefined);
    await save();
    expect(number("request-retry").value).toBe("8");
  });

  it("goes back to saying where the settings are kept at the next edit", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    await save();
    fireEvent.click(toggle("claude-cloak"));
    expect(footPath()).toBe(`Kept in ${PATH}`);
  });

  it("saves a second time against the revision the first save returned", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    await save();
    fireEvent.click(toggle("debug"));
    await save();
    expect(saves()).toEqual([
      { revision: "rev-1", changes: { debug: true } },
      { revision: "rev-2", changes: { debug: false } },
    ]);
    expect(toggle("debug").getAttribute("aria-checked")).toBe("false");
  });

  it("locks the page while the save is under way", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    const slow = deferred<CommandExecResponse>();
    override = (call) => (call.method === "PATCH" ? slow.promise : undefined);
    fireEvent.click(saveButton());
    expect(saveButton().textContent).toBe("Saving…");
    expect(saveButton().disabled).toBe(true);
    expect(button("Discard").disabled).toBe(true);
    expect(toggle("debug").disabled).toBe(true);
    expect(choice("routing").disabled).toBe(true);
    expect(number("request-retry").disabled).toBe(true);
    await act(async () => {
      slow.resolve(answer({ ...server, revision: "rev-2", values: { ...server.values, debug: true } }));
      await flush();
    });
    expect(saveButton().textContent).toBe("Save");
    expect(toggle("debug").disabled).toBe(false);
    expect(choice("routing").disabled).toBe(false);
    expect(number("request-retry").disabled).toBe(false);
  });

  it("reports that the proxy now waits for a restart", async () => {
    await setup();
    fireEvent.click(toggle("codex-websockets"));
    override = (call) => (call.method === "PATCH" ? answer({ ...server, revision: "rev-2", restart_fields: ["codex-websockets"] }) : undefined);
    await save();
    expect(document.querySelector(".settings > .proxy-latest")?.textContent).toBe("Restart the proxy to apply: codex-websockets.");
  });
});

describe("FuseboxSettings: a save that fails", () => {
  it("offers to reload when the config was changed elsewhere, keeping the edits on screen", async () => {
    await setup();
    server = { ...server, revision: "rev-9", values: { ...server.values, "request-retry": 8 } };
    fireEvent.click(toggle("debug"));
    await save();
    expect(errorLine()).toBe("The config file changed on disk. Reload and try again.Reload");
    expect(toggle("debug").getAttribute("aria-checked")).toBe("true");
    expect(changed("debug")).toBe(true);
    expect(saveButton().disabled).toBe(false);
    expect(footPath()).toBe(`Kept in ${PATH}`);
  });

  it("reads the config again on Reload: the edits go, the other side's changes show", async () => {
    await setup();
    server = { ...server, revision: "rev-9", values: { ...server.values, "request-retry": 8 } };
    fireEvent.click(toggle("debug"));
    await save();
    fireEvent.click(button("Reload"));
    await settle();
    expect(calls.map((c) => c.method)).toEqual(["GET", "PATCH", "GET"]);
    expect(errorLine()).toBeNull();
    expect(toggle("debug").getAttribute("aria-checked")).toBe("false");
    expect(number("request-retry").value).toBe("8");
    expect(saveButton().disabled).toBe(true);
  });

  it("saves against the new revision after a reload", async () => {
    await setup();
    server = { ...server, revision: "rev-9" };
    fireEvent.click(toggle("debug"));
    await save();
    fireEvent.click(button("Reload"));
    await settle();
    fireEvent.click(toggle("debug"));
    await save();
    expect(saves().slice(-1)[0]).toEqual({ revision: "rev-9", changes: { debug: true } });
    expect(errorLine()).toBeNull();
    expect(footPath()).toBe(`Saved to ${PATH}`);
  });

  it("shows what the proxy said for any other refusal, with no Reload", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    override = (call) => (call.method === "PATCH" ? answer({ error: "config file is read-only" }, 500) : undefined);
    await save();
    expect(errorLine()).toBe("config file is read-only");
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    expect(toggle("debug").getAttribute("aria-checked")).toBe("true");
    expect(saveButton().disabled).toBe(false);
    expect(saveButton().textContent).toBe("Save");
  });

  it("names the status when the answer is not the proxy's own", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    override = (call) => (call.method === "PATCH" ? answer("<html>Bad Gateway</html>", 502) : undefined);
    await save();
    expect(errorLine()).toBe("Fusebox answered 502.");
  });

  it("says why the proxy could not be reached", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    override = (call) => (call.method === "PATCH" ? unreachable : undefined);
    await save();
    expect(errorLine()).toBe("Failed to connect to 127.0.0.1 port 8317 after 0 ms: Couldn't connect to server");
  });

  it("shows the reason when the request itself fails", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    override = (call) => {
      if (call.method === "PATCH") throw new Error("app-server is not running");
      return undefined;
    };
    await save();
    expect(errorLine()).toBe("Error: app-server is not running");
    expect(saveButton().disabled).toBe(false);
  });

  it("keeps the page open when a save is refused for want of the key", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    override = (call) => (call.method === "PATCH" ? answer({ error: "management key required" }, 401) : undefined);
    await save();
    expect(document.querySelector(".proxy-locked")).toBeNull();
    expect(errorLine()).toBe("management key required");
    expect(toggle("debug").getAttribute("aria-checked")).toBe("true");
  });

  it("drops the message on Discard", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    override = (call) => (call.method === "PATCH" ? answer({ error: "config file is read-only" }, 500) : undefined);
    await save();
    fireEvent.click(button("Discard"));
    expect(errorLine()).toBeNull();
    expect(toggle("debug").getAttribute("aria-checked")).toBe("false");
  });

  it("drops the message once a later save goes through", async () => {
    await setup();
    fireEvent.click(toggle("debug"));
    override = (call) => (call.method === "PATCH" ? answer({ error: "config file is read-only" }, 500) : undefined);
    await save();
    override = () => undefined;
    await save();
    expect(errorLine()).toBeNull();
    expect(footPath()).toBe(`Saved to ${PATH}`);
  });
});

describe("FuseboxSettings: settings that cannot be read", () => {
  it("explains that the app keeps no key when the proxy asks for one, and points to the dashboard", async () => {
    override = () => answer({ error: "management key required" }, 401);
    await setup();
    const locked = document.querySelector(".proxy-locked")!;
    expect(locked.querySelector("span")!.textContent).toBe(
      "Fusebox asks for its management key. This app does not read or keep keys, so its settings are changed in its own dashboard.",
    );
    expect(document.querySelector(".settings")).toBeNull();
    fireEvent.click(button("Open the dashboard"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("http://127.0.0.1:8317");
  });

  it("uses the proxy's own name in that explanation", async () => {
    override = () => answer({}, 401);
    await setup({ ...FUSEBOX, name: "Office proxy", url: "http://127.0.0.1:9000" });
    expect(document.querySelector(".proxy-locked span")!.textContent).toMatch(/^Office proxy asks for its management key\./);
    fireEvent.click(button("Open the dashboard"));
    expect(open).toHaveBeenCalledWith("http://127.0.0.1:9000");
  });

  it("shows what the proxy said when it forbids the request", async () => {
    override = () => answer({ error: "The management API only answers this machine." }, 403);
    await setup();
    expect(document.querySelector(".proxy-locked span")!.textContent).toBe("The management API only answers this machine.");
    expect(screen.queryByRole("button", { name: "Open the dashboard" })).not.toBeNull();
  });

  it("shows why the proxy could not be reached, as an error", async () => {
    override = () => unreachable;
    await setup();
    const line = document.querySelector(".error.small")!;
    expect(line.textContent).toBe("Failed to connect to 127.0.0.1 port 8317 after 0 ms: Couldn't connect to server");
    expect(document.querySelector(".settings")).toBeNull();
    expect(document.querySelector(".proxy-locked")).toBeNull();
  });

  it("says the proxy does not answer when curl gives no reason", async () => {
    override = () => ({ exitCode: 28, stdout: "", stderr: "" });
    await setup();
    expect(document.querySelector(".error.small")!.textContent).toBe("Fusebox does not answer at http://127.0.0.1:8317.");
  });

  it("names the status of an answer that is not the proxy's", async () => {
    override = () => answer("<html>Not Found</html>", 404);
    await setup();
    expect(document.querySelector(".error.small")!.textContent).toBe("Fusebox answered 404.");
  });

  it("shows the reason when the request itself fails", async () => {
    override = () => {
      throw new Error("app-server is not running");
    };
    await setup();
    expect(document.querySelector(".error.small")!.textContent).toBe("Error: app-server is not running");
  });
});

describe("FuseboxSettings: the proxy's dashboard", () => {
  it("opens the dashboard for what this page does not edit", async () => {
    await setup();
    const more = button("More in the dashboard");
    expect(more.getAttribute("title")).toBe("Keys, clients, TLS and webhooks are set in the proxy's own dashboard");
    fireEvent.click(more);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("http://127.0.0.1:8317");
  });
});
