import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), start: vi.fn() } }));

import { b64ToText, textToB64 } from "../src/lib/fs";
import { shCommand } from "../src/lib/platform";
import {
  addProvider,
  checkModels,
  credentialReader,
  editProvider,
  isCredentialId,
  isEndpoint,
  isEnvName,
  keySource,
  makeDefault,
  readConfigFacts,
  removeProvider,
  storeKey,
  type ConfigFacts,
  type KeySource,
} from "../src/lib/providers";
import { rpc } from "../src/lib/rpc";
import type { GatewayAuth } from "../src/protocol/v2/GatewayAuth";
import type { ModelProviderSummary } from "../src/protocol/v2/ModelProviderSummary";

const request = vi.mocked(rpc.request);
const start = vi.mocked(rpc.start);

const HOME = "/home/me/.hcodex";
const WINDOWS_HOME = "C:\\Users\\Some User\\.hcodex";
const BIN = "/home/me/.hcodex/bin/hcodex";
const KEY = "sk-test-123";

type Params = Record<string, unknown>;
type Call = [method: string, params: Params];

/** Every request in the order it was sent. */
let log: Call[];
/** What the server answers, by method. A method without an entry fails the request. */
let routes: Record<string, (params: Params) => unknown>;

const sent = (method: string) => log.filter(([m]) => m === method).map(([, params]) => params);
const methods = () => log.map(([method]) => method);
/** A file write as `[path, text]`. */
const writes = () => sent("fs/writeFile").map((p) => [p.path, b64ToText(String(p.dataBase64))]);

const gateway = (id: string, auth: GatewayAuth = { mode: "none" }, over: Partial<ModelProviderSummary> = {}): ModelProviderSummary => ({
  id,
  name: id,
  canEdit: true,
  baseUrl: `https://${id}.example.dev/v1`,
  settings: { type: "customGateway", auth },
  ...over,
});

const NONE: KeySource = { kind: "none" };
const STORED: KeySource = { kind: "stored" };
const reads = (name: string): KeySource => ({ kind: "env", name });

beforeEach(() => {
  log = [];
  routes = {
    "fs/createDirectory": () => ({}),
    // No key file is there yet, unless a test says one is.
    "fs/getMetadata": () => {
      throw new Error("fs/getMetadata: No such file or directory");
    },
    "fs/writeFile": () => ({}),
    "fs/remove": () => ({}),
    "command/exec": () => ({ exitCode: 0, stdout: "", stderr: "" }),
    "config/batchWrite": () => ({ status: "ok" }),
    "config/value/write": () => ({ status: "ok" }),
    "modelProvider/default/set": () => ({ status: "ok" }),
    "modelProvider/list": () => ({ data: [], defaultProviderId: "openai", canChangeDefault: true }),
    // The server derives the id of a new provider from its name.
    "modelProvider/config/write": ({ settings }) => {
      const s = settings as { providerId?: string; name?: string; baseUrl?: string };
      const id = s.providerId ?? String(s.name).toLowerCase().replace(/[^a-z0-9]+/g, "-");
      return { provider: gateway(id, { mode: "none" }, { name: s.name ?? id, baseUrl: s.baseUrl ?? null }) };
    },
  };
  request.mockImplementation(((method: string, params?: unknown) => {
    log.push([method, (params ?? {}) as Params]);
    const handler = routes[method];
    if (!handler) return Promise.reject(new Error(`unexpected request ${method}`));
    try {
      return Promise.resolve(handler((params ?? {}) as Params));
    } catch (e) {
      return Promise.reject(e);
    }
  }) as typeof rpc.request);
});

describe("what a provider id, a variable name and an address may be", () => {
  it("takes only letters, digits, - and _ as an id a key can be filed under", () => {
    expect(["hibox", "open-router_2", "A1"].every(isCredentialId)).toBe(true);
    expect(["", "my.gw", "a b", "../evil", "a/b", "a\\b", "gw:1"].some(isCredentialId)).toBe(false);
  });

  it("takes a shell variable name, not a value", () => {
    expect(["HIBOX_API_KEY", "_key", "k9"].every(isEnvName)).toBe(true);
    expect(["", "9KEY", "MY-KEY", "MY KEY", "$KEY", "sk-test-123"].some(isEnvName)).toBe(false);
  });

  it("takes an http(s) address without a key, a query or a fragment in it", () => {
    expect(["https://hibox.example.dev/v1", "http://127.0.0.1:8317/v1", "http://localhost:11434"].every(isEndpoint)).toBe(true);
    expect(
      ["", "hibox.example.dev", "ftp://hibox.example.dev", "file:///etc/passwd", "https://user:secret@hibox.example.dev/v1", "https://hibox.example.dev/v1?key=1", "https://hibox.example.dev/v1#x"].some(
        isEndpoint,
      ),
    ).toBe(false);
  });
});

describe("keySource", () => {
  it("says no key, or which variable is read, from what the server reports", () => {
    expect(keySource(gateway("gw"), [])).toEqual({ kind: "none" });
    expect(keySource(gateway("gw", { mode: "environmentVariable", envKey: "GW_KEY" }), [])).toEqual({ kind: "env", name: "GW_KEY" });
  });

  it("tells a key stored for the provider from any other outside sign-in", () => {
    const outside = gateway("gw", { mode: "externallyConfigured", envKey: null });
    expect(keySource(outside, ["gw"])).toEqual({ kind: "stored" });
    expect(keySource(outside, ["other"])).toEqual({ kind: "external" });
  });

  it("has nothing to say about a provider that is not a custom one", () => {
    expect(keySource({ id: "openai", name: "OpenAI", canEdit: false, baseUrl: null, settings: { type: "openai" } }, [])).toBeNull();
  });
});

describe("readConfigFacts", () => {
  const config = (values: Record<string, unknown>) => (routes["config/read"] = () => ({ config: values }));

  it("reads the config of the given folder, without its origins", async () => {
    config({});
    await readConfigFacts("C:\\work\\app");
    expect(log).toEqual([["config/read", { cwd: "C:\\work\\app", excludeOrigins: true }]]);
  });

  it("gives the configured default provider and model", async () => {
    config({ model_provider: "hibox", model: "gpt-5" });
    expect(await readConfigFacts("/work")).toMatchObject({ defaultId: "hibox", model: "gpt-5" });
  });

  it("falls back to the provider hcodex itself falls back to, and to no model", async () => {
    config({});
    expect(await readConfigFacts("/work")).toMatchObject({ defaultId: "local-proxy", model: null });
  });

  it("finds the providers whose key is stored, and the command that reads a stored key", async () => {
    config({
      model_providers: {
        hibox: { name: "hibox", auth: { command: BIN, args: ["provider-credential", "hibox"] } },
        vault: { name: "vault", auth: { command: "/usr/bin/vault-token", args: ["print"] } },
        plain: { name: "plain", env_key: "PLAIN_KEY" },
      },
    });
    expect(await readConfigFacts("/work")).toMatchObject({ stored: ["hibox"], reader: BIN });
  });

  it("does not count a provider that reads another provider's stored key as having its own", async () => {
    config({ model_providers: { copy: { auth: { command: BIN, args: ["provider-credential", "hibox"] } } } });
    expect(await readConfigFacts("/work")).toMatchObject({ stored: [], reader: BIN });
  });

  it("knows no reader when no provider has a stored key", async () => {
    config({ model_providers: { vault: { auth: { command: "/usr/bin/vault-token", args: [] } }, odd: "not a table", bare: {} } });
    expect(await readConfigFacts("/work")).toMatchObject({ stored: [], reader: null });
  });

  it("keeps nothing else of the provider tables: they can hold secrets", async () => {
    config({
      model_provider: "hibox",
      model_providers: {
        hibox: { experimental_bearer_token: KEY, http_headers: { Authorization: `Bearer ${KEY}` }, auth: { command: BIN, args: ["provider-credential", "hibox"] } },
        vault: { auth: { command: "/usr/bin/vault-token", args: ["--token", KEY] } },
      },
    });
    const facts = await readConfigFacts("/work");
    expect(JSON.stringify(facts)).not.toContain(KEY);
    expect(Object.keys(facts).sort()).toEqual(["defaultId", "model", "reader", "stored"]);
  });
});

describe("credentialReader", () => {
  const facts = (reader: string | null): ConfigFacts => ({ defaultId: "hibox", model: null, stored: [], reader });

  it("is the hcodex program the app started", async () => {
    start.mockResolvedValue({ codex_bin: BIN, codex_home: null, pid: 4242 });
    expect(await credentialReader(facts("/elsewhere/hcodex"))).toBe(BIN);
  });

  it("takes a Windows path too", async () => {
    start.mockResolvedValue({ codex_bin: "C:\\Users\\Some User\\.hcodex\\bin\\hcodex.exe", codex_home: null, pid: 7 });
    expect(await credentialReader(null)).toBe("C:\\Users\\Some User\\.hcodex\\bin\\hcodex.exe");
  });

  it("is the command an existing provider reads its key with when the app started no program: a server reached over a WebSocket", async () => {
    start.mockResolvedValue({ codex_bin: "ws://127.0.0.1:4599", codex_home: null, pid: 0 });
    expect(await credentialReader(facts(BIN))).toBe(BIN);
    start.mockResolvedValue({ codex_bin: "/codex-ws", codex_home: null, pid: 0 });
    expect(await credentialReader(facts(BIN))).toBe(BIN);
  });

  it("does not take a bare program name for a path", async () => {
    start.mockResolvedValue({ codex_bin: "hcodex", codex_home: null, pid: 4242 });
    expect(await credentialReader(facts(null))).toBeNull();
  });

  it("is unknown when neither is there", async () => {
    start.mockRejectedValue(new Error("not started"));
    expect(await credentialReader(facts(null))).toBeNull();
    expect(await credentialReader(null)).toBeNull();
  });
});

describe("storeKey", () => {
  const DIR = `${HOME}/provider-credentials`;
  const FILE = `${DIR}/hibox.token`;

  const CHMOD: Call = ["command/exec", { command: shCommand('chmod 600 "$1"', "proxy", FILE), timeoutMs: 10000, outputBytesCap: 400_000, sandboxPolicy: { type: "dangerFullAccess" } }];
  const REMOVED = [{ path: FILE, recursive: false, force: true }];
  const keyIsThere = () => {
    routes["fs/getMetadata"] = () => ({ isDirectory: false, isFile: true, isSymlink: false, createdAtMs: 0, modifiedAtMs: 0 });
  };

  it("makes the folder, an empty file, closes it to everyone else, and only then writes the key", async () => {
    await storeKey(HOME, "hibox", KEY);
    expect(log).toEqual([
      ["fs/createDirectory", { path: DIR, recursive: true }],
      ["fs/getMetadata", { path: FILE }],
      ["fs/writeFile", { path: FILE, dataBase64: "" }],
      [
        "command/exec",
        { command: shCommand('chmod 600 "$1"', "proxy", FILE), timeoutMs: 10000, outputBytesCap: 400_000, sandboxPolicy: { type: "dangerFullAccess" } },
      ],
      ["fs/writeFile", { path: FILE, dataBase64: textToB64(KEY) }],
    ]);
  });

  it("never writes the key when the file could not be closed to others", async () => {
    routes["command/exec"] = () => ({ exitCode: 1, stdout: "", stderr: "chmod: Operation not permitted\n" });
    await expect(storeKey(HOME, "hibox", KEY)).rejects.toThrow("chmod: Operation not permitted");
    expect(writes()).toEqual([[FILE, ""]]);
    // The empty file goes again: hcodex would read it as a key.
    expect(sent("fs/remove")).toEqual(REMOVED);
  });

  it("takes the empty file away again when the key could not be written into it", async () => {
    routes["fs/writeFile"] = ({ dataBase64 }) => {
      if (dataBase64) throw new Error("fs/writeFile: disk full");
      return {};
    };
    await expect(storeKey(HOME, "hibox", KEY)).rejects.toThrow("disk full");
    expect(methods().slice(-1)).toEqual(["fs/remove"]);
    expect(sent("fs/remove")).toEqual(REMOVED);
  });

  it("replaces a key that is already there in one write, without emptying the file first", async () => {
    keyIsThere();
    await storeKey(HOME, "hibox", KEY);
    expect(log).toEqual([["fs/createDirectory", { path: DIR, recursive: true }], ["fs/getMetadata", { path: FILE }], CHMOD, ["fs/writeFile", { path: FILE, dataBase64: textToB64(KEY) }]]);
  });

  it("leaves the key that is there as it is when the file could not be closed to others", async () => {
    keyIsThere();
    routes["command/exec"] = () => ({ exitCode: 1, stdout: "", stderr: "chmod: Operation not permitted\n" });
    await expect(storeKey(HOME, "hibox", KEY)).rejects.toThrow("chmod: Operation not permitted");
    expect(writes()).toEqual([]);
    expect(sent("fs/remove")).toEqual([]);
  });

  it("does not delete the key that is there when the new one could not be written", async () => {
    keyIsThere();
    routes["fs/writeFile"] = () => {
      throw new Error("fs/writeFile: disk full");
    };
    await expect(storeKey(HOME, "hibox", KEY)).rejects.toThrow("disk full");
    expect(sent("fs/remove")).toEqual([]);
  });

  it("never writes the key when the shell could not be run at all", async () => {
    routes["command/exec"] = () => {
      throw new Error("command/exec: no such file");
    };
    await expect(storeKey(HOME, "hibox", KEY)).rejects.toThrow("no such file");
    expect(writes()).toEqual([[FILE, ""]]);
  });

  it("skips that step on Windows, where the file is the user's alone already", async () => {
    await storeKey(WINDOWS_HOME, "hibox", KEY);
    const file = `${WINDOWS_HOME}/provider-credentials/hibox.token`;
    expect(methods()).toEqual(["fs/createDirectory", "fs/getMetadata", "fs/writeFile", "fs/writeFile"]);
    expect(writes()).toEqual([
      [file, ""],
      [file, KEY],
    ]);
  });

  it("stores the key without the blanks and line ends a paste brings", async () => {
    await storeKey(HOME, "hibox", `  ${KEY}\r\n`);
    expect(writes()[1]).toEqual([FILE, KEY]);
  });

  it("does not put a blank in the place of a stored key", async () => {
    await expect(storeKey(HOME, "hibox", " \r\n")).rejects.toThrow("The key is empty.");
    expect(log).toEqual([]);
  });

  it("sends nothing for an id that could leave the credentials folder", async () => {
    for (const id of ["../config", "a/b", "a\\b", "", "my.gw"]) {
      await expect(storeKey(HOME, id, KEY)).rejects.toThrow();
    }
    expect(log).toEqual([]);
  });

  it("keeps the key out of the error when the server's message repeats what was sent", async () => {
    routes["fs/writeFile"] = ({ dataBase64 }) => {
      if (dataBase64) throw new Error(`fs/writeFile: cannot write ${b64ToText(String(dataBase64))} (${String(dataBase64)})`);
      return {};
    };
    const error = await storeKey(HOME, "hibox", KEY).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("cannot write");
    expect((error as Error).message).not.toContain(KEY);
    expect((error as Error).message).not.toContain(textToB64(KEY));
  });
});

/** Everything that went to the config, as one text: a key must never be in it. */
const configText = () => JSON.stringify(log.filter(([method]) => method.startsWith("config/") || method.startsWith("modelProvider/")));

describe("addProvider", () => {
  const env = { home: HOME, reader: BIN };

  it("creates a provider without a key from its name and address alone", async () => {
    const saved = await addProvider(env, { name: "Hibox", baseUrl: "https://hibox.example.dev/v1", key: { kind: "none" } });
    expect(log).toEqual([["modelProvider/config/write", { settings: { type: "customGateway", name: "Hibox", baseUrl: "https://hibox.example.dev/v1" } }]]);
    expect(saved.provider.id).toBe("hibox");
    expect(saved.keyError).toBeNull();
  });

  it("creates a provider that reads a variable with the variable's name", async () => {
    await addProvider(env, { name: "Hibox", baseUrl: "https://hibox.example.dev/v1", key: { kind: "env", name: "HIBOX_API_KEY" } });
    expect(log).toEqual([
      ["modelProvider/config/write", { settings: { type: "customGateway", name: "Hibox", baseUrl: "https://hibox.example.dev/v1", envKey: "HIBOX_API_KEY" } }],
    ]);
  });

  it("sends the name and the address without the blanks around them", async () => {
    await addProvider(env, { name: "  Hibox ", baseUrl: " https://hibox.example.dev/v1  ", key: { kind: "env", name: " HIBOX_API_KEY " } });
    expect(sent("modelProvider/config/write")).toEqual([{ settings: { type: "customGateway", name: "Hibox", baseUrl: "https://hibox.example.dev/v1", envKey: "HIBOX_API_KEY" } }]);
  });

  it("stores a pasted key under the id the server gave, then points the provider at the command that reads it", async () => {
    const saved = await addProvider(env, { name: "Hibox Gateway", baseUrl: "https://hibox.example.dev/v1", key: { kind: "paste", key: KEY } });
    const file = `${HOME}/provider-credentials/hibox-gateway.token`;
    expect(methods()).toEqual(["modelProvider/config/write", "fs/createDirectory", "fs/getMetadata", "fs/writeFile", "command/exec", "fs/writeFile", "config/batchWrite"]);
    expect(sent("modelProvider/config/write")).toEqual([{ settings: { type: "customGateway", name: "Hibox Gateway", baseUrl: "https://hibox.example.dev/v1" } }]);
    expect(writes()).toEqual([
      [file, ""],
      [file, KEY],
    ]);
    expect(sent("config/batchWrite")).toEqual([
      {
        edits: [
          { keyPath: 'model_providers."hibox-gateway".env_key', value: null, mergeStrategy: "replace" },
          { keyPath: 'model_providers."hibox-gateway".experimental_bearer_token', value: null, mergeStrategy: "replace" },
          { keyPath: 'model_providers."hibox-gateway".auth', value: null, mergeStrategy: "replace" },
          { keyPath: 'model_providers."hibox-gateway".auth.command', value: BIN, mergeStrategy: "replace" },
          { keyPath: 'model_providers."hibox-gateway".auth.args', value: ["provider-credential", "hibox-gateway"], mergeStrategy: "replace" },
        ],
      },
    ]);
    expect(saved).toMatchObject({ provider: { id: "hibox-gateway" }, keyError: null });
  });

  it("never puts the pasted key in the config", async () => {
    await addProvider(env, { name: "Hibox", baseUrl: "https://hibox.example.dev/v1", key: { kind: "paste", key: KEY } });
    expect(configText()).not.toContain(KEY);
    expect(configText()).not.toContain(textToB64(KEY));
  });

  it("creates nothing when a key was pasted and no program is known that could read it back", async () => {
    await expect(addProvider({ home: HOME, reader: null }, { name: "Hibox", baseUrl: "https://hibox.example.dev/v1", key: { kind: "paste", key: KEY } })).rejects.toThrow();
    expect(log).toEqual([]);
  });

  it("fails, with the server's reason, when the provider is refused", async () => {
    routes["modelProvider/config/write"] = () => {
      throw new Error("modelProvider/config/write: Enter an HTTP(S) base URL without credentials, a query, or a fragment.");
    };
    await expect(addProvider(env, { name: "Hibox", baseUrl: "https://hibox.example.dev/v1", key: { kind: "paste", key: KEY } })).rejects.toThrow("Enter an HTTP(S) base URL");
    expect(methods()).toEqual(["modelProvider/config/write"]);
  });

  it("keeps the new provider and says why when its key could not be stored", async () => {
    routes["command/exec"] = () => ({ exitCode: 1, stdout: "", stderr: "chmod: Operation not permitted" });
    const saved = await addProvider(env, { name: "Hibox", baseUrl: "https://hibox.example.dev/v1", key: { kind: "paste", key: KEY } });
    expect(saved.provider.id).toBe("hibox");
    expect(saved.keyError).toBe("chmod: Operation not permitted");
    expect(sent("config/batchWrite")).toEqual([]);
    // The half-made file goes: nothing reads it.
    expect(sent("fs/remove")).toEqual([{ path: `${HOME}/provider-credentials/hibox.token`, recursive: false, force: true }]);
  });

  it("takes the stored key away again when the provider could not be pointed at it", async () => {
    routes["config/batchWrite"] = () => {
      throw new Error("config/batchWrite: Invalid configuration");
    };
    const saved = await addProvider(env, { name: "Hibox", baseUrl: "https://hibox.example.dev/v1", key: { kind: "paste", key: KEY } });
    expect(saved.keyError).toBe("config/batchWrite: Invalid configuration");
    expect(methods().slice(-2)).toEqual(["config/batchWrite", "fs/remove"]);
  });
});

describe("editProvider", () => {
  const env = { home: HOME, reader: BIN };
  const hibox = gateway("hibox", { mode: "environmentVariable", envKey: "HIBOX_API_KEY" }, { name: "Hibox" });
  const same = { name: "Hibox", baseUrl: "https://hibox.example.dev/v1" };

  it("sends nothing when nothing was changed", async () => {
    const saved = await editProvider(env, { provider: hibox, source: reads("HIBOX_API_KEY") }, { ...same, key: { kind: "env", name: "HIBOX_API_KEY" } });
    expect(log).toEqual([]);
    expect(saved).toEqual({ provider: hibox, keyError: null });
  });

  it("leaves a provider on its variable when no program is known that could read a pasted key back", async () => {
    const saved = await editProvider({ home: HOME, reader: null }, { provider: hibox, source: reads("HIBOX_API_KEY") }, { ...same, key: { kind: "paste", key: KEY } });
    expect(saved.keyError).toMatch(/hcodex/);
    expect(log).toEqual([]);
  });

  it("deletes no file for a provider whose id cannot name one", async () => {
    const odd = gateway("../config", { mode: "externallyConfigured", envKey: null }, { name: "Hibox" });
    const saved = await editProvider(env, { provider: odd, source: { kind: "stored" } as never }, { name: "Hibox", baseUrl: odd.baseUrl!, key: { kind: "none" } });
    expect(saved).toMatchObject({ keyError: null, keyLeft: null });
    expect(methods()).toEqual(["config/batchWrite"]);
  });

  it("sends only the name when only the name was changed", async () => {
    await editProvider(env, { provider: hibox, source: reads("HIBOX_API_KEY") }, { ...same, name: "Hibox EU", key: { kind: "env", name: "HIBOX_API_KEY" } });
    expect(log).toEqual([["modelProvider/config/write", { settings: { type: "customGateway", providerId: "hibox", name: "Hibox EU" } }]]);
  });

  it("sends only the address when only the address was changed", async () => {
    await editProvider(env, { provider: hibox, source: reads("HIBOX_API_KEY") }, { ...same, baseUrl: "https://eu.hibox.example.dev/v1", key: { kind: "env", name: "HIBOX_API_KEY" } });
    expect(log).toEqual([["modelProvider/config/write", { settings: { type: "customGateway", providerId: "hibox", baseUrl: "https://eu.hibox.example.dev/v1" } }]]);
  });

  it("leaves an address the server would not show alone when its field was left empty", async () => {
    const hidden = { ...hibox, baseUrl: null };
    await editProvider(env, { provider: hidden, source: reads("HIBOX_API_KEY") }, { name: "Hibox", baseUrl: "", key: { kind: "env", name: "HIBOX_API_KEY" } });
    expect(log).toEqual([]);
  });

  it("sends another variable's name, and null to stop reading one", async () => {
    await editProvider(env, { provider: hibox, source: reads("HIBOX_API_KEY") }, { ...same, key: { kind: "env", name: "OTHER_KEY" } });
    await editProvider(env, { provider: hibox, source: reads("HIBOX_API_KEY") }, { ...same, key: { kind: "none" } });
    expect(log).toEqual([
      ["modelProvider/config/write", { settings: { type: "customGateway", providerId: "hibox", envKey: "OTHER_KEY" } }],
      ["modelProvider/config/write", { settings: { type: "customGateway", providerId: "hibox", envKey: null } }],
    ]);
  });

  it("returns the provider as the server has it after the change", async () => {
    const saved = await editProvider(env, { provider: hibox, source: reads("HIBOX_API_KEY") }, { ...same, name: "Hibox EU", key: { kind: "env", name: "HIBOX_API_KEY" } });
    expect(saved.provider.name).toBe("Hibox EU");
  });

  it("stores a key pasted for a provider that had none, and points the provider at it", async () => {
    const plain = gateway("hibox", { mode: "none" }, { name: "Hibox" });
    const saved = await editProvider(env, { provider: plain, source: NONE }, { ...same, key: { kind: "paste", key: KEY } });
    expect(methods()).toEqual(["fs/createDirectory", "fs/getMetadata", "fs/writeFile", "command/exec", "fs/writeFile", "config/batchWrite"]);
    expect(writes()[1]).toEqual([`${HOME}/provider-credentials/hibox.token`, KEY]);
    expect((sent("config/batchWrite")[0].edits as Array<{ keyPath: string }>).map((e) => e.keyPath)).toEqual([
      'model_providers."hibox".env_key',
      'model_providers."hibox".experimental_bearer_token',
      'model_providers."hibox".auth',
      'model_providers."hibox".auth.command',
      'model_providers."hibox".auth.args',
    ]);
    expect(configText()).not.toContain(KEY);
    expect(saved.keyError).toBeNull();
  });

  it("does not send the variable's removal itself: pointing the provider at the stored key clears it", async () => {
    await editProvider(env, { provider: hibox, source: reads("HIBOX_API_KEY") }, { ...same, key: { kind: "paste", key: KEY } });
    expect(sent("modelProvider/config/write")).toEqual([]);
    expect(sent("config/batchWrite")).toHaveLength(1);
  });

  it("only rewrites the key file when a provider with a stored key gets another key", async () => {
    const stored = gateway("hibox", { mode: "externallyConfigured", envKey: null }, { name: "Hibox" });
    routes["fs/getMetadata"] = () => ({ isDirectory: false, isFile: true, isSymlink: false, createdAtMs: 0, modifiedAtMs: 0 });
    await editProvider({ home: HOME, reader: null }, { provider: stored, source: STORED }, { ...same, key: { kind: "paste", key: KEY } });
    expect(methods()).toEqual(["fs/createDirectory", "fs/getMetadata", "command/exec", "fs/writeFile"]);
    expect(writes()).toEqual([[`${HOME}/provider-credentials/hibox.token`, KEY]]);
  });

  it("leaves the stored key alone when it is kept", async () => {
    const stored = gateway("hibox", { mode: "externallyConfigured", envKey: null }, { name: "Hibox" });
    await editProvider(env, { provider: stored, source: STORED }, { ...same, name: "Hibox EU", key: { kind: "keep" } });
    expect(log).toEqual([["modelProvider/config/write", { settings: { type: "customGateway", providerId: "hibox", name: "Hibox EU" } }]]);
  });

  it("drops the stored key, file included, when the provider goes over to a variable", async () => {
    const stored = gateway("hibox", { mode: "externallyConfigured", envKey: null }, { name: "Hibox" });
    await editProvider(env, { provider: stored, source: STORED }, { ...same, key: { kind: "env", name: "HIBOX_API_KEY" } });
    expect(log).toEqual([
      [
        "config/batchWrite",
        {
          edits: [
            { keyPath: 'model_providers."hibox".auth', value: null, mergeStrategy: "replace" },
            { keyPath: 'model_providers."hibox".env_key', value: "HIBOX_API_KEY", mergeStrategy: "replace" },
          ],
        },
      ],
      ["fs/remove", { path: `${HOME}/provider-credentials/hibox.token`, recursive: false, force: true }],
    ]);
  });

  it("drops the stored key when the provider goes over to no key at all", async () => {
    const stored = gateway("hibox", { mode: "externallyConfigured", envKey: null }, { name: "Hibox" });
    await editProvider(env, { provider: stored, source: STORED }, { ...same, key: { kind: "none" } });
    expect(sent("config/batchWrite")).toEqual([{ edits: [{ keyPath: 'model_providers."hibox".auth', value: null, mergeStrategy: "replace" }] }]);
    expect(sent("fs/remove")).toHaveLength(1);
  });

  it("refuses a variable name the server would never get to check", async () => {
    const stored = gateway("hibox", { mode: "externallyConfigured", envKey: null }, { name: "Hibox" });
    await expect(editProvider(env, { provider: stored, source: STORED }, { ...same, key: { kind: "env", name: "MY KEY" } })).rejects.toThrow();
    expect(log).toEqual([]);
  });

  it("keeps the stored key's file when the config still points at it", async () => {
    routes["config/batchWrite"] = () => {
      throw new Error("config/batchWrite: read-only");
    };
    const stored = gateway("hibox", { mode: "externallyConfigured", envKey: null }, { name: "Hibox" });
    const saved = await editProvider(env, { provider: stored, source: STORED }, { ...same, key: { kind: "none" } });
    expect(saved.keyError).toBe("config/batchWrite: read-only");
    expect(saved.keyLeft).toBeNull();
    expect(sent("fs/remove")).toEqual([]);
  });

  it("says the key was left behind, not that nothing changed, when its file could not be deleted", async () => {
    routes["fs/remove"] = () => {
      throw new Error("fs/remove: permission denied");
    };
    const stored = gateway("hibox", { mode: "externallyConfigured", envKey: null }, { name: "Hibox" });
    const saved = await editProvider(env, { provider: stored, source: STORED }, { ...same, key: { kind: "none" } });
    expect(sent("config/batchWrite")).toHaveLength(1);
    expect(saved).toMatchObject({ keyError: null, keyLeft: "fs/remove: permission denied" });
  });

  it("does not touch the sign-in of a provider that signs in some other way", async () => {
    const outside = gateway("vault", { mode: "externallyConfigured", envKey: null }, { name: "Vault" });
    await editProvider(env, { provider: outside, source: { kind: "external" } }, { name: "Vault 2", baseUrl: "https://vault.example.dev/v1", key: { kind: "keep" } });
    expect(log).toEqual([["modelProvider/config/write", { settings: { type: "customGateway", providerId: "vault", name: "Vault 2" } }]]);
  });

  it("saves the name first and reports a key that could not be stored after it", async () => {
    routes["fs/writeFile"] = () => {
      throw new Error("fs/writeFile: disk full");
    };
    const plain = gateway("hibox", { mode: "none" }, { name: "Hibox" });
    const saved = await editProvider(env, { provider: plain, source: NONE }, { ...same, name: "Hibox EU", key: { kind: "paste", key: KEY } });
    expect(methods().slice(0, 2)).toEqual(["modelProvider/config/write", "fs/createDirectory"]);
    expect(saved.provider.name).toBe("Hibox EU");
    expect(saved.keyError).toBe("fs/writeFile: disk full");
    expect(sent("config/batchWrite")).toEqual([]);
  });

  it("changes nothing when the name is refused, the key included", async () => {
    routes["modelProvider/config/write"] = () => {
      throw new Error("modelProvider/config/write: This name is reserved for a built-in provider.");
    };
    const plain = gateway("hibox", { mode: "none" }, { name: "Hibox" });
    await expect(editProvider(env, { provider: plain, source: NONE }, { ...same, name: "OpenAI", key: { kind: "paste", key: KEY } })).rejects.toThrow("reserved");
    expect(methods()).toEqual(["modelProvider/config/write"]);
  });
});

describe("removeProvider", () => {
  it("clears the provider's table from the config, by its quoted id", async () => {
    await removeProvider(HOME, "hibox");
    expect(sent("config/value/write")).toEqual([{ keyPath: 'model_providers."hibox"', value: null, mergeStrategy: "replace" }]);
  });

  it("escapes an id that has a quote or a backslash in it", async () => {
    await removeProvider(HOME, 'my "odd\\gw');
    expect(sent("config/value/write")[0].keyPath).toBe('model_providers."my \\"odd\\\\gw"');
  });

  it("asks which provider is the default right before, and removes nothing when it is this one", async () => {
    routes["modelProvider/list"] = () => ({ data: [gateway("hibox")], defaultProviderId: "hibox", canChangeDefault: true });
    await expect(removeProvider(HOME, "hibox")).rejects.toThrow("default");
    expect(methods()).toEqual(["modelProvider/list"]);
  });

  it("deletes the key filed under its id after the config entry is gone", async () => {
    const out = await removeProvider(HOME, "hibox");
    expect(methods()).toEqual(["modelProvider/list", "config/value/write", "fs/remove"]);
    expect(sent("fs/remove")).toEqual([{ path: `${HOME}/provider-credentials/hibox.token`, recursive: false, force: true }]);
    expect(out).toEqual({ keyError: null });
  });

  it("never deletes the profile file the user may have edited", async () => {
    await removeProvider(HOME, "hibox");
    expect(JSON.stringify(log)).not.toContain("config.toml");
  });

  it("keeps the stored key when the config entry could not be cleared", async () => {
    routes["config/value/write"] = () => {
      throw new Error("config/value/write: read-only");
    };
    await expect(removeProvider(HOME, "hibox")).rejects.toThrow("read-only");
    expect(sent("fs/remove")).toEqual([]);
  });

  it("says so when the provider is gone and its stored key could not be deleted", async () => {
    routes["fs/remove"] = () => {
      throw new Error("fs/remove: permission denied");
    };
    expect(await removeProvider(HOME, "hibox")).toEqual({ keyError: "fs/remove: permission denied" });
  });

  it("builds no file path from an id that could leave the credentials folder", async () => {
    await removeProvider(HOME, "../config");
    expect(sent("fs/remove")).toEqual([]);
  });
});

describe("makeDefault", () => {
  it("sets the default provider, and leaves the configured model alone", async () => {
    await makeDefault("ollama");
    expect(log).toEqual([["modelProvider/default/set", { providerId: "ollama" }]]);
  });
});

describe("checkModels", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lists the provider's models, hidden ones too, as the model picker does", async () => {
    routes["model/list"] = () => ({ data: [{ model: "gpt-5" }, { model: "gpt-5-mini" }], nextCursor: null });
    expect(await checkModels("hibox")).toEqual({ models: ["gpt-5", "gpt-5-mini"] });
    expect(log).toEqual([["model/list", { modelProvider: "hibox", includeHidden: true }]]);
  });

  it("gives the provider's error when it cannot list them", async () => {
    routes["model/list"] = () => {
      throw new Error("model/list: 401 Unauthorized");
    };
    expect(await checkModels("hibox")).toEqual({ error: "model/list: 401 Unauthorized" });
  });

  it("takes a key that was just pasted out of an error that repeats it", async () => {
    routes["model/list"] = () => {
      throw new Error(`model/list: 401 Incorrect API key provided: ${KEY}`);
    };
    expect(await checkModels("hibox", ` ${KEY}\n`)).toEqual({ error: "model/list: 401 Incorrect API key provided: …" });
  });

  it("gives up on a provider that does not answer", async () => {
    routes["model/list"] = () => new Promise(() => {});
    const check = checkModels("hibox");
    await vi.advanceTimersByTimeAsync(8000);
    expect(await check).toEqual({ error: "timed out" });
  });
});
