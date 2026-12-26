// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, flush, render, screen, within } from "./dom";

vi.mock("../src/lib/rpc", () => ({
  rpc: {
    request: vi.fn(),
    notify: vi.fn(),
    onNotification: vi.fn(),
    onServerRequest: vi.fn(),
    onLog: vi.fn(),
    onExit: vi.fn(),
    start: vi.fn(),
    initialize: vi.fn(),
    stop: vi.fn(),
  },
}));

import { ProvidersPage } from "../src/components/ProvidersPage";
import { b64ToText } from "../src/lib/fs";
import type { Catalog } from "../src/lib/models";
import { shCommand } from "../src/lib/platform";
import { rpc } from "../src/lib/rpc";
import type { GatewayAuth } from "../src/protocol/v2/GatewayAuth";
import type { ModelProviderSummary } from "../src/protocol/v2/ModelProviderSummary";

type Props = ComponentProps<typeof ProvidersPage>;
type Params = Record<string, unknown>;

const request = vi.mocked(rpc.request);

const HOME = "/home/me/.hcodex";
const BIN = "/home/me/.hcodex/bin/hcodex";
const KEY = "sk-test-123";
const tokenFile = (id: string) => `${HOME}/provider-credentials/${id}.token`;

/** A provider's table in config.toml. */
type Table = { name?: string; base_url?: string; env_key?: string; auth?: { command?: string; args?: string[] }; [field: string]: unknown };

/** A config and a file system that the page's requests change, as the real server's would. */
let server: {
  tables: Record<string, Table>;
  /** `model_provider`; null when the config does not name one. */
  defaultId: string | null;
  model: string | null;
  canChangeDefault: boolean;
  /** Ids the server reports as not editable. */
  readOnly: string[];
  /** What each provider lists, or why it cannot. */
  models: Record<string, string[] | Error>;
  files: Record<string, string>;
  /** Files closed to other users. */
  closed: string[];
};
/** Every request in the order it was sent. */
let log: Array<[method: string, params: Params]>;
/** Key files that held a key while other users could still read them. */
let leaks: string[];
/** Answers that replace the server's own, by method. */
let override: Record<string, (params: Params) => unknown>;

const sent = (method: string) => log.filter(([m]) => m === method).map(([, params]) => params);
const methods = () => log.map(([method]) => method);
const since = (mark: number) => log.slice(mark).map(([method]) => method);
/** Everything sent except the content of the key file: where a key must never be. */
const allButKeyFile = () => JSON.stringify(log.filter(([method]) => method !== "fs/writeFile"));

function summarize(id: string): ModelProviderSummary {
  const t = server.tables[id];
  const outside = !!t.auth || "experimental_bearer_token" in t || "http_headers" in t;
  const auth: GatewayAuth = outside ? { mode: "externallyConfigured", envKey: t.env_key ?? null } : t.env_key ? { mode: "environmentVariable", envKey: t.env_key } : { mode: "none" };
  return { id, name: t.name ?? id, canEdit: !server.readOnly.includes(id), baseUrl: t.base_url ?? null, settings: { type: "customGateway", auth } };
}

/** One config edit, by its key path `model_providers."<id>"[.field[.field]]`. */
function applyEdit(keyPath: string, value: unknown) {
  if (keyPath === "model") {
    if (typeof value !== "string" || !value) throw new Error("the page only ever names a model");
    server.model = value;
    return;
  }
  const m = /^model_providers\."([^"]+)"(?:\.(.+))?$/.exec(keyPath);
  if (!m) throw new Error(`unexpected key path ${keyPath}`);
  const [, id, rest] = m;
  if (!rest) {
    if (value !== null) throw new Error("the page never writes a whole provider table");
    delete server.tables[id];
    return;
  }
  const fields = rest.split(".");
  let at: Record<string, unknown> = (server.tables[id] ??= {});
  for (const f of fields.slice(0, -1)) at = (at[f] ??= {}) as Record<string, unknown>;
  const leaf = fields[fields.length - 1];
  if (value === null) delete at[leaf];
  else at[leaf] = value;
}

const checkTables = () => {
  for (const [id, t] of Object.entries(server.tables)) {
    if (t.auth && t.env_key) throw new Error(`Invalid configuration: model_providers.${id}: provider auth cannot be combined with env_key`);
  }
};

function answer(method: string, params: Params): unknown {
  switch (method) {
    case "modelProvider/list":
      return {
        data: [...Object.keys(server.tables).sort().map(summarize), { id: "openai", name: "OpenAI", canEdit: false, baseUrl: null, settings: { type: "openai" } }],
        defaultProviderId: server.defaultId ?? "openai",
        canChangeDefault: server.canChangeDefault,
      };
    case "config/read":
      return { config: { ...(server.defaultId ? { model_provider: server.defaultId } : {}), model: server.model, model_providers: server.tables } };
    case "modelProvider/config/write": {
      const s = params.settings as { providerId?: string; name?: string; baseUrl?: string; envKey?: string | null };
      let id = s.providerId;
      if (!id) {
        id = String(s.name).toLowerCase().replace(/[^a-z0-9]+/g, "-");
        server.tables[id] = { wire_api: "responses" };
      }
      const t = server.tables[id];
      if (!t) throw new Error("modelProvider/config/write: Unknown provider ID.");
      if ("envKey" in s && t.auth) throw new Error("modelProvider/config/write: Authentication is configured externally. Omit envKey to preserve it.");
      if (s.name !== undefined) t.name = s.name;
      if (s.baseUrl !== undefined) t.base_url = s.baseUrl;
      if (s.envKey === null) delete t.env_key;
      else if (s.envKey !== undefined) t.env_key = s.envKey;
      return { provider: summarize(id) };
    }
    case "modelProvider/default/set":
      server.defaultId = String(params.providerId);
      return { status: "ok" };
    case "config/batchWrite":
      for (const e of params.edits as Array<{ keyPath: string; value: unknown }>) applyEdit(e.keyPath, e.value);
      checkTables();
      return { status: "ok" };
    case "config/value/write":
      applyEdit(String(params.keyPath), params.value);
      return { status: "ok" };
    case "model/list": {
      const listed = server.models[String(params.modelProvider)];
      if (listed instanceof Error) throw listed;
      return { data: (listed ?? []).map((model) => ({ model })), nextCursor: null };
    }
    case "fs/createDirectory":
      return {};
    case "fs/getMetadata":
      if (!(String(params.path) in server.files)) throw new Error("fs/getMetadata: No such file or directory");
      return { isDirectory: false, isFile: true, isSymlink: false, createdAtMs: 0, modifiedAtMs: 0 };
    case "fs/writeFile": {
      const path = String(params.path);
      const text = b64ToText(String(params.dataBase64));
      if (text && !server.closed.includes(path)) leaks.push(path);
      server.files[path] = text;
      return {};
    }
    case "fs/remove":
      delete server.files[String(params.path)];
      return {};
    case "command/exec": {
      const command = params.command as string[];
      const path = command[command.length - 1];
      if (JSON.stringify(command) !== JSON.stringify(shCommand('chmod 600 "$1"', "proxy", path))) throw new Error(`unexpected command ${command.join(" ")}`);
      server.closed.push(path);
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    default:
      throw new Error(`unexpected request ${method}`);
  }
}

/** The catalog the app would load from the server as it is now: the default first. */
function catalogNow(): Catalog {
  const first = server.defaultId ?? "local-proxy";
  const ids = [first, ...Object.keys(server.tables).filter((id) => id !== first)];
  const providers = ids.map((id) => {
    const listed = server.models[id];
    return { id, name: id, models: Array.isArray(listed) ? listed : [], error: listed instanceof Error ? String(listed) : null };
  });
  return { defaultChoice: { provider: first, model: server.model ?? "" }, providers };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Lets the answers that are already there reach the page. */
const settle = async () => {
  await act(flush);
  await act(flush);
};

async function setup(over: Partial<Props> = {}) {
  const props: Props = { catalog: catalogNow(), cwd: "/work/app", home: HOME, onCatalogChanged: vi.fn(), ...over };
  const view = render(<ProvidersPage {...props} />);
  await settle();
  return { props, view };
}

const rowIds = () => Array.from(document.querySelectorAll(".list-row .list-name")).map((n) => n.textContent);
const row = (id: string) => {
  const found = Array.from(document.querySelectorAll<HTMLElement>(".list-row")).find((r) => r.querySelector(".list-name")?.textContent === id);
  if (!found) throw new Error(`no row "${id}"`);
  return found;
};
const detail = (id: string) => row(id).querySelector(".list-detail")?.textContent ?? null;
const badge = (id: string) => row(id).querySelector(".badge")?.textContent ?? null;
const note = (id: string) => row(id).querySelector<HTMLElement>(".provider-note");
const actions = (id: string) => Array.from(row(id).querySelectorAll<HTMLButtonElement>(".provider-actions button"));
const actionNames = (id: string) => actions(id).map((b) => b.textContent!.trim());
const press = (id: string, name: string) => fireEvent.click(within(row(id)).getByRole("button", { name }));
const field = <T extends HTMLElement = HTMLInputElement>(label: string) => screen.getByLabelText(label) as unknown as T;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const form = () => document.querySelector<HTMLFormElement>("form.provider-editor");

/** Opens the Add form and fills in a name and an address. */
function startAdding(name = "Gateway", url = "https://gw.example.dev/v1") {
  fireEvent.click(button("Add provider"));
  type("Name", name);
  type("Base URL", url);
}
const chooseKey = (mode: "none" | "env" | "paste") => fireEvent.change(field<HTMLSelectElement>("API key"), { target: { value: mode } });

beforeEach(() => {
  server = {
    tables: {
      hibox: { name: "Hibox", base_url: "https://hibox.example.dev/v1", env_key: "HIBOX_API_KEY" },
      ollama: { name: "ollama", base_url: "http://localhost:11434/v1" },
    },
    defaultId: "hibox",
    model: "gpt-5",
    canChangeDefault: true,
    readOnly: [],
    models: { hibox: ["gpt-5", "gpt-5-mini"], ollama: ["qwen3"], gateway: ["m1", "m2", "m3"] },
    files: {},
    closed: [],
  };
  log = [];
  leaks = [];
  override = {};
  request.mockImplementation(((method: string, params?: unknown) => {
    const p = (params ?? {}) as Params;
    log.push([method, p]);
    try {
      return Promise.resolve((override[method] ?? ((q: Params) => answer(method, q)))(p));
    } catch (e) {
      return Promise.reject(e);
    }
  }) as typeof rpc.request);
  vi.mocked(rpc.start).mockResolvedValue({ codex_bin: BIN, codex_home: null, pid: 4242 });
});

describe("Providers page: what each provider offers", () => {
  it("asks for the providers and for the config of the session's folder", async () => {
    await setup({ cwd: "C:\\Users\\Some User\\work" });
    expect(log).toEqual([
      ["modelProvider/list", {}],
      ["config/read", { cwd: "C:\\Users\\Some User\\work", excludeOrigins: true }],
    ]);
  });

  it("offers Edit and Remove on a provider the server lets the user change, and Make default on all but the default", async () => {
    await setup();
    expect(actionNames("hibox")).toEqual(["Edit", "Remove"]);
    expect(actionNames("ollama")).toEqual(["Make default", "Edit", "Remove"]);
    expect(badge("hibox")).toBe("default");
    expect(badge("ollama")).toBeNull();
  });

  it("offers no change to a provider the server marks read-only, and says why", async () => {
    server.readOnly = ["ollama"];
    await setup();
    expect(actionNames("ollama")).toEqual(["Make default"]);
    expect(row("ollama").textContent).toContain("Read-only: its settings come from a config this app cannot write.");
    expect(row("hibox").textContent).not.toContain("Read-only");
  });

  it("offers no Make default when the default cannot be changed", async () => {
    server.canChangeDefault = false;
    await setup();
    expect(actionNames("ollama")).toEqual(["Edit", "Remove"]);
  });

  it("takes the built-in local proxy as the default when the config names none, whatever the server's list says", async () => {
    server.defaultId = null;
    server.models["local-proxy"] = ["claude-sonnet-5.5"];
    await setup();
    // The server's list has no local-proxy and calls openai the default.
    expect(rowIds()).toEqual(["local-proxy", "hibox", "ollama"]);
    expect(badge("local-proxy")).toBe("default");
    expect(actionNames("local-proxy")).toEqual([]);
    expect(row("local-proxy").textContent).toContain("Built in: nothing to change here.");
    expect(actionNames("hibox")).toEqual(["Make default", "Edit", "Remove"]);
  });

  it("says nothing about a provider being built in before the server has answered", async () => {
    override["modelProvider/list"] = () => new Promise(() => {});
    await setup();
    expect(rowIds()).toEqual(["hibox", "ollama"]);
    expect(document.body.textContent).not.toContain("Built in");
    expect(actionNames("hibox")).toEqual([]);
  });

  it("shows how each provider gets its key, and never a key", async () => {
    server.tables.stored = { name: "stored", base_url: "https://stored.example.dev/v1", auth: { command: BIN, args: ["provider-credential", "stored"] } };
    server.tables.vault = { name: "vault", base_url: "https://vault.example.dev/v1", experimental_bearer_token: KEY };
    await setup();
    expect(detail("hibox")).toBe("2 models · https://hibox.example.dev/v1 · reads $HIBOX_API_KEY");
    expect(detail("ollama")).toBe("1 model · http://localhost:11434/v1 · no key");
    expect(detail("stored")).toBe("0 models · https://stored.example.dev/v1 · a key is stored");
    expect(detail("vault")).toBe("0 models · https://vault.example.dev/v1 · signs in its own way");
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it("names a provider by its id, with its name beside it when that differs", async () => {
    await setup();
    expect(row("hibox").querySelector(".list-head")?.textContent).toContain("Hibox");
    expect(row("ollama").querySelector(".provider-name")).toBeNull();
  });
});

describe("Providers page: adding a provider", () => {
  it("opens an empty form, and closes it on Discard without asking the server anything", async () => {
    await setup();
    const before = log.length;
    fireEvent.click(button("Add provider"));
    expect(field("Name").value).toBe("");
    expect(field("Base URL").value).toBe("");
    expect(field<HTMLSelectElement>("API key").value).toBe("none");
    fireEvent.click(button("Discard"));
    expect(form()).toBeNull();
    expect(log).toHaveLength(before);
  });

  it("keeps Add disabled until there is a name and an address the server would take", async () => {
    await setup();
    fireEvent.click(button("Add provider"));
    expect(button("Add").disabled).toBe(true);
    type("Name", "Gateway");
    expect(button("Add").disabled).toBe(true);
    type("Base URL", "https://user:secret@gw.example.dev/v1");
    expect(button("Add").disabled).toBe(true);
    expect(field("Base URL").classList.contains("invalid")).toBe(true);
    expect(field("Base URL").getAttribute("aria-invalid")).toBe("true");
    expect(form()!.textContent).toContain("An http(s) address, with no key, query or fragment in it.");
    type("Base URL", "https://gw.example.dev/v1");
    expect(field("Base URL").getAttribute("aria-invalid")).toBe("false");
    expect(button("Add").disabled).toBe(false);
  });

  it("marks the field that is wrong, says what is wrong with it, and stops once it is right", async () => {
    await setup();
    const problem = () => form()!.querySelector(".settings-foot .minus")?.textContent ?? null;
    const marked = () => Array.from(form()!.querySelectorAll("input")).filter((i) => i.classList.contains("invalid") || i.getAttribute("aria-invalid") === "true").length;
    fireEvent.click(button("Add provider"));
    // An empty form is not wrong yet.
    expect([problem(), marked()]).toEqual([null, 0]);
    type("Name", "G");
    type("Name", " ");
    expect([problem(), marked()]).toEqual(["A provider needs a name.", 1]);
    expect(field("Name").className).toBe("invalid");
    type("Name", "Gateway");
    expect([problem(), marked()]).toEqual([null, 0]);
    type("Base URL", "gw.example.dev");
    expect([problem(), marked()]).toEqual(["An http(s) address, with no key, query or fragment in it.", 1]);
    type("Base URL", " https://gw.example.dev/v1 ");
    expect([problem(), marked()]).toEqual([null, 0]);
    chooseKey("env");
    expect([problem(), marked()]).toEqual([null, 0]);
    expect(button("Add").disabled).toBe(true);
    type("Variable name", "sk-live-123");
    expect([problem(), marked()]).toEqual(["A variable's name: letters, digits and _, not starting with a digit.", 1]);
    expect(field("Variable name").classList.contains("invalid")).toBe(true);
    type("Variable name", " GATEWAY_KEY ");
    expect([problem(), marked()]).toEqual([null, 0]);
    expect(button("Add").disabled).toBe(false);
    // The name of a variable the form no longer uses is not held against it.
    type("Variable name", "sk-live-123");
    chooseKey("none");
    expect([problem(), marked()]).toEqual([null, 0]);
    expect(button("Add").disabled).toBe(false);
  });

  it("sends nothing when Enter is pressed in a form that is not finished", async () => {
    await setup();
    startAdding("Gateway", "");
    const mark = log.length;
    fireEvent.submit(form()!);
    await settle();
    expect(log.length).toBe(mark);
    expect(form()).not.toBeNull();
  });

  it("forgets a pasted key when the key is to come from somewhere else after all", async () => {
    await setup();
    startAdding();
    chooseKey("paste");
    type("Key", KEY);
    expect(button("Add").disabled).toBe(false);
    chooseKey("env");
    chooseKey("paste");
    expect(field("Key").value).toBe("");
    expect(button("Add").disabled).toBe(true);
  });

  it("takes the reason of a refused save away while the next one is under way", async () => {
    await setup();
    override["modelProvider/config/write"] = () => {
      throw new Error("modelProvider/config/write: The user configuration is not writable.");
    };
    startAdding();
    fireEvent.click(button("Add"));
    await settle();
    expect(form()!.querySelector(".error")).not.toBeNull();
    override["modelProvider/config/write"] = () => new Promise(() => {});
    fireEvent.click(button("Add"));
    await settle();
    expect(form()!.querySelector(".error")).toBeNull();
  });

  it("creates a provider without a key, then checks that it lists its models", async () => {
    const { props } = await setup();
    const mark = log.length;
    startAdding("Gateway", "https://gw.example.dev/v1");
    fireEvent.click(button("Add"));
    await settle();
    expect(log[mark]).toEqual(["modelProvider/config/write", { settings: { type: "customGateway", name: "Gateway", baseUrl: "https://gw.example.dev/v1" } }]);
    expect(sent("model/list")).toEqual([{ modelProvider: "gateway", includeHidden: true }]);
    expect(form()).toBeNull();
    // The catalog the page was given does not have it yet; the row is there all the same.
    expect(rowIds()).toEqual(["hibox", "ollama", "gateway"]);
    expect(detail("gateway")).toBe("3 models · https://gw.example.dev/v1 · no key");
    expect(note("gateway")?.textContent).toBe("Added. 3 models.");
    expect(note("gateway")?.className).toBe("provider-note");
    expect(props.onCatalogChanged).toHaveBeenCalledTimes(1);
  });

  it("creates a provider that reads its key from a variable, by the variable's name", async () => {
    await setup();
    startAdding();
    chooseKey("env");
    expect(button("Add").disabled).toBe(true);
    type("Variable name", "sk-test-123");
    expect(field("Variable name").getAttribute("aria-invalid")).toBe("true");
    expect(button("Add").disabled).toBe(true);
    type("Variable name", "GATEWAY_API_KEY");
    fireEvent.click(button("Add"));
    await settle();
    expect(sent("modelProvider/config/write")).toEqual([{ settings: { type: "customGateway", name: "Gateway", baseUrl: "https://gw.example.dev/v1", envKey: "GATEWAY_API_KEY" } }]);
    expect(detail("gateway")).toBe("3 models · https://gw.example.dev/v1 · reads $GATEWAY_API_KEY");
  });

  it("stores a pasted key in a file closed to others before the key goes in, and points the provider at it", async () => {
    await setup();
    const mark = log.length;
    startAdding();
    chooseKey("paste");
    expect(button("Add").disabled).toBe(true);
    type("Key", KEY);
    fireEvent.click(button("Add"));
    await settle();
    expect(since(mark).slice(0, 7)).toEqual(["modelProvider/config/write", "fs/createDirectory", "fs/getMetadata", "fs/writeFile", "command/exec", "fs/writeFile", "config/batchWrite"]);
    expect(sent("fs/writeFile").map((p) => [p.path, b64ToText(String(p.dataBase64))])).toEqual([
      [tokenFile("gateway"), ""],
      [tokenFile("gateway"), KEY],
    ]);
    expect(leaks).toEqual([]);
    expect(server.tables.gateway).toEqual({
      wire_api: "responses",
      name: "Gateway",
      base_url: "https://gw.example.dev/v1",
      auth: { command: BIN, args: ["provider-credential", "gateway"] },
    });
    expect(detail("gateway")).toBe("3 models · https://gw.example.dev/v1 · a key is stored");
    expect(note("gateway")?.textContent).toBe("Added. 3 models.");
  });

  it("keeps a pasted key out of the config, the page, the notes and the console", async () => {
    const said = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error"), vi.spyOn(console, "debug")];
    server.models.gateway = new Error(`model/list: 401 for ${KEY}`);
    await setup();
    startAdding();
    chooseKey("paste");
    type("Key", KEY);
    // The field itself is the only place the key is while it is typed.
    expect(field("Key").getAttribute("type")).toBe("password");
    expect(field("Key").getAttribute("value")).toBeNull();
    fireEvent.click(button("Add"));
    await settle();
    expect(allButKeyFile()).not.toContain(KEY);
    expect(JSON.stringify(server.tables)).not.toContain(KEY);
    expect(document.querySelectorAll("input[type=password]")).toHaveLength(0);
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(JSON.stringify(said.flatMap((spy) => spy.mock.calls))).not.toContain(KEY);
  });

  it("says plainly that the provider is saved when the check fails, and undoes nothing", async () => {
    server.models.gateway = new Error("model/list: connection refused");
    const { props } = await setup();
    startAdding();
    fireEvent.click(button("Add"));
    await settle();
    expect(note("gateway")?.textContent).toBe("Added, but its models could not be listed: model/list: connection refused. The provider is saved as it is.");
    expect(note("gateway")?.className).toBe("provider-note warn");
    expect(row("gateway").querySelector(".list-detail .warn")?.textContent).toBe("model/list: connection refused");
    expect(server.tables.gateway).toBeDefined();
    expect(sent("config/value/write")).toEqual([]);
    expect(props.onCatalogChanged).toHaveBeenCalledTimes(1);
  });

  it("shows the server's refusal in the form and keeps what was typed", async () => {
    override["modelProvider/config/write"] = () => {
      throw new Error("modelProvider/config/write: This name is reserved for a built-in provider. Enter a different custom provider name.");
    };
    const { props } = await setup();
    startAdding("OpenAI");
    fireEvent.click(button("Add"));
    await settle();
    expect(form()!.querySelector(".error")?.textContent).toBe("modelProvider/config/write: This name is reserved for a built-in provider. Enter a different custom provider name.");
    expect(field("Name").value).toBe("OpenAI");
    expect(button("Add").disabled).toBe(false);
    expect(props.onCatalogChanged).not.toHaveBeenCalled();
  });

  it("says Saving while the provider is being created and holds the form", async () => {
    const pending = deferred<unknown>();
    override["modelProvider/config/write"] = () => pending.promise;
    await setup();
    startAdding();
    fireEvent.click(button("Add"));
    await settle();
    expect(button("Saving…").disabled).toBe(true);
    expect(button("Discard").disabled).toBe(true);
    expect(field("Name").closest("fieldset")?.disabled).toBe(true);
    pending.resolve(answer("modelProvider/config/write", { settings: { type: "customGateway", name: "Gateway", baseUrl: "https://gw.example.dev/v1" } }));
    await settle();
    expect(form()).toBeNull();
  });

  it("offers no pasted key when the hcodex program is not known, and says why", async () => {
    vi.mocked(rpc.start).mockResolvedValue({ codex_bin: "ws://127.0.0.1:4599", codex_home: null, pid: 0 });
    await setup();
    startAdding();
    const paste = Array.from(field<HTMLSelectElement>("API key").options).find((o) => o.value === "paste")!;
    expect(paste.disabled).toBe(true);
    expect(form()!.textContent).toContain("Pasting a key needs the path of the hcodex program, which is not known here. Use a variable instead.");
  });

  it("says nothing of the kind when the program is known", async () => {
    await setup();
    startAdding();
    expect(Array.from(field<HTMLSelectElement>("API key").options).every((o) => !o.disabled)).toBe(true);
    expect(form()!.textContent).not.toContain("Pasting a key needs");
  });

  it("takes the program from a provider that already has a stored key when the app started none", async () => {
    vi.mocked(rpc.start).mockResolvedValue({ codex_bin: "ws://127.0.0.1:4599", codex_home: null, pid: 0 });
    server.tables.stored = { name: "stored", base_url: "https://stored.example.dev/v1", auth: { command: "/opt/hcodex/bin/hcodex", args: ["provider-credential", "stored"] } };
    await setup();
    startAdding();
    chooseKey("paste");
    type("Key", KEY);
    fireEvent.click(button("Add"));
    await settle();
    expect(server.tables.gateway.auth).toEqual({ command: "/opt/hcodex/bin/hcodex", args: ["provider-credential", "gateway"] });
  });

  it("keeps the provider and says the key was not stored when it could not be", async () => {
    override["command/exec"] = () => ({ exitCode: 1, stdout: "", stderr: "chmod: Operation not permitted\n" });
    await setup();
    startAdding();
    chooseKey("paste");
    type("Key", KEY);
    fireEvent.click(button("Add"));
    await settle();
    expect(note("gateway")?.textContent).toBe("Added, but the key was not stored: chmod: Operation not permitted. Edit the provider to paste it again.");
    expect(note("gateway")?.className).toBe("provider-note bad");
    expect(detail("gateway")).toContain("no key");
    expect(leaks).toEqual([]);
    expect(Object.values(server.files)).not.toContain(KEY);
  });
});

describe("Providers page: editing a provider", () => {
  it("fills the form from what the server reports, with the key field empty", async () => {
    await setup();
    press("hibox", "Edit");
    expect(field("Name").value).toBe("Hibox");
    expect(field("Base URL").value).toBe("https://hibox.example.dev/v1");
    expect(field<HTMLSelectElement>("API key").value).toBe("env");
    expect(field("Variable name").value).toBe("HIBOX_API_KEY");
    expect(form()!.textContent).toContain("Reads $HIBOX_API_KEY.");
    chooseKey("paste");
    expect(field("Key").value).toBe("");
  });

  it("says a provider without a key has none", async () => {
    await setup();
    press("ollama", "Edit");
    expect(field<HTMLSelectElement>("API key").value).toBe("none");
    expect(form()!.textContent).toContain("No key.");
  });

  it("keeps Save disabled until something is changed, and again when it is changed back", async () => {
    await setup();
    press("hibox", "Edit");
    expect(button("Save").disabled).toBe(true);
    type("Name", "Hibox EU");
    expect(button("Save").disabled).toBe(false);
    type("Name", "Hibox");
    expect(button("Save").disabled).toBe(true);
  });

  it("sends only the field that changed, then checks the provider again", async () => {
    const { props } = await setup();
    const mark = log.length;
    press("hibox", "Edit");
    type("Base URL", "https://eu.hibox.example.dev/v1");
    fireEvent.click(button("Save"));
    await settle();
    expect(log[mark]).toEqual(["modelProvider/config/write", { settings: { type: "customGateway", providerId: "hibox", baseUrl: "https://eu.hibox.example.dev/v1" } }]);
    expect(sent("model/list")).toEqual([{ modelProvider: "hibox", includeHidden: true }]);
    expect(form()).toBeNull();
    expect(detail("hibox")).toBe("2 models · https://eu.hibox.example.dev/v1 · reads $HIBOX_API_KEY");
    expect(note("hibox")?.textContent).toBe("Saved. 2 models.");
    expect(props.onCatalogChanged).toHaveBeenCalledTimes(1);
  });

  it("will not save a provider without a name or with an address emptied", async () => {
    await setup();
    press("hibox", "Edit");
    type("Name", "  ");
    expect(field("Name").getAttribute("aria-invalid")).toBe("true");
    expect(button("Save").disabled).toBe(true);
    type("Name", "Hibox");
    type("Base URL", "");
    expect(field("Base URL").getAttribute("aria-invalid")).toBe("true");
    expect(button("Save").disabled).toBe(true);
  });

  it("stops reading a variable when the key is set to none", async () => {
    await setup();
    press("hibox", "Edit");
    chooseKey("none");
    fireEvent.click(button("Save"));
    await settle();
    expect(sent("modelProvider/config/write")).toEqual([{ settings: { type: "customGateway", providerId: "hibox", envKey: null } }]);
    expect(detail("hibox")).toContain("no key");
  });

  it("moves a provider from a variable to a pasted key, clearing the variable", async () => {
    await setup();
    press("hibox", "Edit");
    chooseKey("paste");
    expect(button("Save").disabled).toBe(true);
    type("Key", KEY);
    fireEvent.click(button("Save"));
    await settle();
    expect(server.tables.hibox).toEqual({ name: "Hibox", base_url: "https://hibox.example.dev/v1", auth: { command: BIN, args: ["provider-credential", "hibox"] } });
    expect(server.files[tokenFile("hibox")]).toBe(KEY);
    expect(leaks).toEqual([]);
    expect(allButKeyFile()).not.toContain(KEY);
    expect(detail("hibox")).toContain("a key is stored");
    expect(note("hibox")?.textContent).toBe("Saved. 2 models.");
  });

  describe("a provider with a stored key", () => {
    beforeEach(() => {
      server.tables.hibox = { name: "Hibox", base_url: "https://hibox.example.dev/v1", auth: { command: BIN, args: ["provider-credential", "hibox"] } };
      server.files[tokenFile("hibox")] = "sk-test-old";
      server.closed.push(tokenFile("hibox"));
    });

    it("says a key is stored and shows an empty field to replace it, never the key", async () => {
      await setup();
      press("hibox", "Edit");
      expect(form()!.textContent).toContain("A key is stored.");
      expect(field<HTMLSelectElement>("API key").value).toBe("paste");
      expect(field("Key").value).toBe("");
      expect(field("Key").getAttribute("placeholder")).toBe("Leave empty to keep the stored key");
      expect(document.body.innerHTML).not.toContain("sk-test-old");
      expect(methods()).not.toContain("fs/readFile");
    });

    it("keeps the stored key when the field is left empty", async () => {
      await setup();
      const mark = log.length;
      press("hibox", "Edit");
      type("Name", "Hibox EU");
      fireEvent.click(button("Save"));
      await settle();
      expect(log[mark]).toEqual(["modelProvider/config/write", { settings: { type: "customGateway", providerId: "hibox", name: "Hibox EU" } }]);
      expect(since(mark).filter((m) => m.startsWith("fs/") || m === "config/batchWrite")).toEqual([]);
      expect(server.files[tokenFile("hibox")]).toBe("sk-test-old");
    });

    it("only rewrites the key file when another key is pasted", async () => {
      await setup();
      const mark = log.length;
      press("hibox", "Edit");
      type("Key", KEY);
      fireEvent.click(button("Save"));
      await settle();
      expect(since(mark).filter((m) => m !== "modelProvider/list" && m !== "config/read" && m !== "model/list")).toEqual(["fs/createDirectory", "fs/getMetadata", "command/exec", "fs/writeFile"]);
      expect(server.files[tokenFile("hibox")]).toBe(KEY);
      expect(leaks).toEqual([]);
      expect(server.tables.hibox.auth).toEqual({ command: BIN, args: ["provider-credential", "hibox"] });
      expect(note("hibox")?.textContent).toBe("Saved. 2 models.");
    });

    it("keeps the stored key when the new one could not be put in its place", async () => {
      override["command/exec"] = () => ({ exitCode: 1, stdout: "", stderr: "chmod: Operation not permitted" });
      await setup();
      press("hibox", "Edit");
      type("Key", KEY);
      fireEvent.click(button("Save"));
      await settle();
      expect(server.files[tokenFile("hibox")]).toBe("sk-test-old");
      expect(note("hibox")?.textContent).toBe("The key was not changed: chmod: Operation not permitted.");
    });

    it("says the old key is still on the disk when the provider left it and its file would not go", async () => {
      override["fs/remove"] = () => {
        throw new Error("fs/remove: permission denied");
      };
      await setup();
      press("hibox", "Edit");
      chooseKey("none");
      fireEvent.click(button("Save"));
      await settle();
      expect(server.tables.hibox.auth).toBeUndefined();
      expect(note("hibox")?.textContent).toBe("Saved, but the stored key it no longer uses could not be deleted: fs/remove: permission denied.");
      expect(note("hibox")?.className).toBe("provider-note warn");
    });

    it("drops the stored key when the provider is put on a variable", async () => {
      await setup();
      press("hibox", "Edit");
      chooseKey("env");
      type("Variable name", "HIBOX_API_KEY");
      fireEvent.click(button("Save"));
      await settle();
      expect(server.tables.hibox).toEqual({ name: "Hibox", base_url: "https://hibox.example.dev/v1", env_key: "HIBOX_API_KEY" });
      expect(server.files[tokenFile("hibox")]).toBeUndefined();
      expect(detail("hibox")).toContain("reads $HIBOX_API_KEY");
    });
  });

  it("leaves the sign-in of a provider that signs in its own way alone, and still renames it", async () => {
    server.tables.vault = { name: "Vault", base_url: "https://vault.example.dev/v1", http_headers: { "X-Team": "a" } };
    await setup();
    press("vault", "Edit");
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(form()!.textContent).toContain("Signs in its own way, set outside this app. That is left as it is.");
    type("Name", "Vault 2");
    fireEvent.click(button("Save"));
    await settle();
    expect(sent("modelProvider/config/write")).toEqual([{ settings: { type: "customGateway", providerId: "vault", name: "Vault 2" } }]);
    expect(server.tables.vault.http_headers).toEqual({ "X-Team": "a" });
  });

  it("offers no pasted key for a provider whose id a key cannot be filed under", async () => {
    server.tables["my.gw"] = { name: "my.gw", base_url: "https://gw.example.dev/v1" };
    await setup();
    press("my.gw", "Edit");
    expect(Array.from(field<HTMLSelectElement>("API key").options).find((o) => o.value === "paste")!.disabled).toBe(true);
    expect(form()!.textContent).toContain("No key can be stored for this provider: its id has more than letters, digits, - and _.");
  });

  it("says what was saved and what was not when the key could not be stored", async () => {
    override["fs/writeFile"] = () => {
      throw new Error("fs/writeFile: disk full");
    };
    await setup();
    press("ollama", "Edit");
    type("Name", "Ollama local");
    chooseKey("paste");
    type("Key", KEY);
    fireEvent.click(button("Save"));
    await settle();
    expect(server.tables.ollama.name).toBe("Ollama local");
    expect(note("ollama")?.textContent).toBe("Saved, but the key was not changed: fs/writeFile: disk full.");
    expect(note("ollama")?.className).toBe("provider-note bad");
  });

  it("keeps one form open at a time, and closes it on a second Edit", async () => {
    await setup();
    const legend = () => Array.from(document.querySelectorAll("form.provider-editor legend")).map((l) => l.textContent);
    press("hibox", "Edit");
    expect(legend()).toEqual(["Edit hibox"]);
    press("ollama", "Edit");
    expect(legend()).toEqual(["Edit ollama"]);
    fireEvent.click(button("Add provider"));
    expect(legend()).toEqual(["New provider"]);
    press("ollama", "Edit");
    expect(legend()).toEqual(["Edit ollama"]);
    press("ollama", "Edit");
    expect(legend()).toEqual([]);
  });

  it("closes the form on Discard and sends nothing", async () => {
    await setup();
    const before = log.length;
    press("hibox", "Edit");
    type("Name", "Something else");
    fireEvent.click(button("Discard"));
    expect(form()).toBeNull();
    expect(log).toHaveLength(before);
    press("hibox", "Edit");
    expect(field("Name").value).toBe("Hibox");
  });
});

describe("Providers page: removing a provider", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for a second click, and forgets the first after four seconds", async () => {
    vi.useFakeTimers();
    render(<ProvidersPage catalog={catalogNow()} cwd="/work/app" home={HOME} onCatalogChanged={vi.fn()} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const before = log.length;
    press("ollama", "Remove");
    expect(actionNames("ollama")).toEqual(["Make default", "Edit", "Click again to remove"]);
    expect(log).toHaveLength(before);
    await act(() => vi.advanceTimersByTimeAsync(3999));
    expect(actionNames("ollama")).toContain("Click again to remove");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(actionNames("ollama")).toEqual(["Make default", "Edit", "Remove"]);
    expect(server.tables.ollama).toBeDefined();
  });

  it("clears the provider from the config on the second click, and says the profile file was left", async () => {
    const { props } = await setup();
    press("ollama", "Remove");
    press("ollama", "Click again to remove");
    await settle();
    expect(sent("config/value/write")).toEqual([{ keyPath: 'model_providers."ollama"', value: null, mergeStrategy: "replace" }]);
    // Asked for whether or not a key is known to be there: one may be, and nothing would use it now.
    expect(sent("fs/remove")).toEqual([{ path: tokenFile("ollama"), recursive: false, force: true }]);
    // The catalog the page was given still has it; the row is gone all the same.
    expect(rowIds()).toEqual(["hibox"]);
    expect(screen.getByRole("status").textContent).toBe("Removed ollama. A profile file ollama.config.toml, if there is one, was left as it is.");
    expect(props.onCatalogChanged).toHaveBeenCalledTimes(1);
  });

  it("deletes the stored key of the provider it removed, and nothing else", async () => {
    server.tables.ollama.auth = { command: BIN, args: ["provider-credential", "ollama"] };
    server.files[tokenFile("ollama")] = "sk-test-old";
    server.files[`${HOME}/ollama.config.toml`] = 'model_provider = "ollama"\n';
    await setup();
    const mark = log.length;
    press("ollama", "Remove");
    press("ollama", "Click again to remove");
    await settle();
    // The default is asked for once more right before, then the config entry goes, then the key.
    expect(since(mark).slice(0, 3)).toEqual(["modelProvider/list", "config/value/write", "fs/remove"]);
    expect(sent("fs/remove")).toEqual([{ path: tokenFile("ollama"), recursive: false, force: true }]);
    expect(Object.keys(server.files)).toEqual([`${HOME}/ollama.config.toml`]);
    expect(screen.getByRole("status").textContent).toBe("Removed ollama. Its stored key was deleted. A profile file ollama.config.toml, if there is one, was left as it is.");
  });

  it("refuses to remove the default provider, says to make another one the default first, and sends nothing", async () => {
    await setup();
    const before = log.length;
    press("hibox", "Remove");
    expect(note("hibox")?.textContent).toBe("This is the default provider. Make another one the default first: hcodex does not start when its default provider is gone.");
    expect(note("hibox")?.className).toBe("provider-note bad");
    expect(actionNames("hibox")).toEqual(["Edit", "Remove"]);
    await settle();
    expect(log).toHaveLength(before);
    expect(server.tables.hibox).toBeDefined();
  });

  it("refuses too when the default changed elsewhere after the page was loaded", async () => {
    await setup();
    server.defaultId = "ollama";
    press("ollama", "Remove");
    press("ollama", "Click again to remove");
    await settle();
    expect(sent("config/value/write")).toEqual([]);
    expect(server.tables.ollama).toBeDefined();
    expect(note("ollama")?.textContent).toContain("This is the default provider.");
    expect(badge("ollama")).toBe("default");
  });

  it("keeps the row and gives the server's reason when the config cannot be written", async () => {
    override["config/value/write"] = () => {
      throw new Error("config/value/write: The user configuration is not writable.");
    };
    const { props } = await setup();
    press("ollama", "Remove");
    press("ollama", "Click again to remove");
    await settle();
    expect(rowIds()).toEqual(["hibox", "ollama"]);
    expect(note("ollama")?.textContent).toBe("config/value/write: The user configuration is not writable.");
    expect(screen.queryByRole("status")).toBeNull();
    expect(props.onCatalogChanged).not.toHaveBeenCalled();
  });

  it("says so when the provider is gone and its stored key could not be deleted", async () => {
    server.tables.ollama.auth = { command: BIN, args: ["provider-credential", "ollama"] };
    override["fs/remove"] = () => {
      throw new Error("fs/remove: permission denied");
    };
    await setup();
    press("ollama", "Remove");
    press("ollama", "Click again to remove");
    await settle();
    expect(rowIds()).toEqual(["hibox"]);
    expect(screen.getByRole("status").textContent).toBe(
      "Removed ollama, but its stored key could not be deleted: fs/remove: permission denied. A profile file ollama.config.toml, if there is one, was left as it is.",
    );
  });

  it("shows a provider again when one of the same name is added after it was removed", async () => {
    await setup();
    press("ollama", "Remove");
    press("ollama", "Click again to remove");
    await settle();
    startAdding("ollama", "http://localhost:11434/v1");
    fireEvent.click(button("Add"));
    await settle();
    expect(rowIds()).toEqual(["hibox", "ollama"]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("asks for two clicks again, and opens no form, for one added back right after it was removed", async () => {
    await setup();
    const table = server.tables.ollama;
    press("ollama", "Edit");
    press("ollama", "Remove");
    press("ollama", "Click again to remove");
    await settle();
    expect(rowIds()).toEqual(["hibox"]);
    expect(form()).toBeNull();
    override["modelProvider/config/write"] = () => {
      server.tables.ollama = table;
      return { provider: summarize("ollama") };
    };
    startAdding("ollama", "http://localhost:11434/v1");
    fireEvent.click(button("Add"));
    await settle();
    expect(actionNames("ollama")).toEqual(["Make default", "Edit", "Remove"]);
    expect(form()).toBeNull();
  });

  it("takes the word about a removed provider away as soon as something else is done", async () => {
    const said = () => document.querySelector(".provider-said")?.textContent ?? null;
    await setup();
    press("ollama", "Remove");
    press("ollama", "Click again to remove");
    await settle();
    expect(said()).toContain("Removed ollama.");
    startAdding();
    fireEvent.click(button("Add"));
    await settle();
    expect(said()).toBeNull();
  });
});

describe("Providers page: making a provider the default", () => {
  it("sets the default provider, moves the badge, and leaves the configured model as it is", async () => {
    server.model = "qwen3";
    const { props } = await setup();
    const mark = log.length;
    press("ollama", "Make default");
    await settle();
    expect(log[mark]).toEqual(["modelProvider/default/set", { providerId: "ollama" }]);
    expect(badge("ollama")).toBe("default");
    expect(badge("hibox")).toBeNull();
    expect(actionNames("ollama")).toEqual(["Edit", "Remove"]);
    expect(actionNames("hibox")).toEqual(["Make default", "Edit", "Remove"]);
    expect(note("ollama")?.textContent).toBe("Now the default.");
    expect(note("ollama")?.className).toBe("provider-note");
    expect(props.onCatalogChanged).toHaveBeenCalledTimes(1);
    expect(server.model).toBe("qwen3");
  });

  it("moves the configured model to the new default's first one when it does not list the old one", async () => {
    const { props } = await setup();
    const mark = log.length;
    press("ollama", "Make default");
    await settle();
    expect(log.slice(mark).filter(([m]) => m.startsWith("config/") && m !== "config/read")).toEqual([["config/value/write", { keyPath: "model", value: "qwen3", mergeStrategy: "replace" }]]);
    expect(server.model).toBe("qwen3");
    expect(note("ollama")?.textContent).toBe("Now the default. New sessions start on qwen3: ollama does not list gpt-5, the model the config had.");
    expect(note("ollama")?.className).toBe("provider-note");
    // Once, after both were written: the app's picker reads the provider and the model together.
    expect(props.onCatalogChanged).toHaveBeenCalledTimes(1);
  });

  it("sets the default before it touches the model", async () => {
    await setup();
    const mark = log.length;
    press("ollama", "Make default");
    await settle();
    const order = since(mark).filter((m) => m === "modelProvider/default/set" || m === "config/value/write");
    expect(order).toEqual(["modelProvider/default/set", "config/value/write"]);
  });

  it("says so, and still reloads the app's providers, when the model could not be changed", async () => {
    override["config/value/write"] = () => {
      throw new Error("config/value/write: The user configuration is not writable.");
    };
    const { props } = await setup();
    press("ollama", "Make default");
    await settle();
    expect(note("ollama")?.textContent).toBe(
      'Now the default. The config still has model = "gpt-5", which ollama does not list, and it could not be changed: config/value/write: The user configuration is not writable.',
    );
    expect(note("ollama")?.className).toBe("provider-note warn");
    expect(badge("ollama")).toBe("default");
    expect(server.model).toBe("gpt-5");
    expect(props.onCatalogChanged).toHaveBeenCalledTimes(1);
  });

  it("leaves the model alone when the new default lists no models at all", async () => {
    server.models.ollama = [];
    await setup();
    const mark = log.length;
    press("ollama", "Make default");
    await settle();
    expect(note("ollama")?.textContent).toBe('Now the default, but it lists no models. The config still has model = "gpt-5".');
    expect(note("ollama")?.className).toBe("provider-note warn");
    expect(since(mark)).not.toContain("config/value/write");
    expect(server.model).toBe("gpt-5");
  });

  it("takes the note about being the default off the provider that no longer is", async () => {
    server.model = null;
    await setup();
    press("ollama", "Make default");
    await settle();
    expect(note("ollama")?.textContent).toBe("Now the default.");
    press("hibox", "Make default");
    await settle();
    expect(note("hibox")?.textContent).toBe("Now the default.");
    expect(note("ollama")).toBeNull();
  });

  it("keeps what another provider's row says about something else", async () => {
    server.model = null;
    server.models.ollama = new Error("model/list: connection refused");
    override["modelProvider/default/set"] = (params) => {
      if (params.providerId === "gateway") throw new Error("modelProvider/default/set: Model provider `gateway` is not configured.");
      server.defaultId = String(params.providerId);
      return { status: "ok" };
    };
    server.tables.gateway = { name: "gateway", base_url: "https://gateway.example.dev/v1" };
    await setup();
    press("gateway", "Make default");
    await settle();
    expect(note("gateway")?.className).toBe("provider-note bad");
    press("ollama", "Make default");
    await settle();
    expect(note("gateway")?.textContent).toBe("modelProvider/default/set: Model provider `gateway` is not configured.");
  });

  it("shows what the new default lists now, in place of the failure the app had for it", async () => {
    server.model = null;
    server.models.ollama = new Error("model/list: connection refused");
    await setup();
    expect(detail("ollama")).toContain("connection refused");
    server.models.ollama = ["qwen3"];
    press("ollama", "Make default");
    await settle();
    expect(detail("ollama")).toBe("1 model · http://localhost:11434/v1 · no key");
  });

  it("says nothing about the model when the config names none", async () => {
    server.model = null;
    await setup();
    press("ollama", "Make default");
    await settle();
    expect(note("ollama")?.textContent).toBe("Now the default.");
  });

  it("says so when the new default's models could not be listed", async () => {
    server.models.ollama = new Error("model/list: connection refused");
    await setup();
    press("ollama", "Make default");
    await settle();
    expect(note("ollama")?.textContent).toBe('Now the default, but its models could not be listed: model/list: connection refused. The config still has model = "gpt-5".');
    expect(note("ollama")?.className).toBe("provider-note warn");
    // What it has is not known: the model stays.
    expect(server.model).toBe("gpt-5");
    expect(methods()).not.toContain("config/value/write");
  });

  it("names no model there when the config has none", async () => {
    server.model = null;
    server.models.ollama = new Error("model/list: connection refused");
    await setup();
    press("ollama", "Make default");
    await settle();
    expect(note("ollama")?.textContent).toBe("Now the default, but its models could not be listed: model/list: connection refused.");
  });

  it("says the model was left as it is when the config could not be read back", async () => {
    await setup();
    override["config/read"] = () => {
      throw new Error("config/read: invalid configuration");
    };
    press("ollama", "Make default");
    await settle();
    expect(note("ollama")?.textContent).toBe("Now the default, but the config could not be read back: its model was left as it is.");
    expect(note("ollama")?.className).toBe("provider-note warn");
    expect(methods()).not.toContain("config/value/write");
  });

  it("gives the server's reason and moves nothing when the default cannot be set", async () => {
    override["modelProvider/default/set"] = () => {
      throw new Error("modelProvider/default/set: The user configuration is not writable.");
    };
    const { props } = await setup();
    press("ollama", "Make default");
    await settle();
    expect(note("ollama")?.textContent).toBe("modelProvider/default/set: The user configuration is not writable.");
    expect(note("ollama")?.className).toBe("provider-note bad");
    expect(badge("hibox")).toBe("default");
    expect(props.onCatalogChanged).not.toHaveBeenCalled();
  });

  it("shows what is running on the row and holds its buttons meanwhile", async () => {
    const pending = deferred<unknown>();
    override["modelProvider/default/set"] = () => pending.promise;
    await setup();
    press("ollama", "Make default");
    await settle();
    expect(badge("ollama")).toBe("Making default…");
    expect(actions("ollama").every((b) => b.disabled)).toBe(true);
    expect(actions("hibox").every((b) => !b.disabled)).toBe(true);
    server.defaultId = "ollama";
    pending.resolve({ status: "ok" });
    await settle();
    expect(badge("ollama")).toBe("default");
    expect(actions("ollama").every((b) => !b.disabled)).toBe(true);
  });
});
