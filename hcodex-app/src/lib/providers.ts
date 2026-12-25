/**
 * Adding, changing and removing model providers.
 *
 * A pasted API key is stored the way the hcodex terminal app stores one, so each reads what the
 * other wrote: the key alone in `<hcodex home>/provider-credentials/<id>.token`, and the
 * provider's `auth` set to the hcodex command that prints that file. The key never goes into
 * config.toml, and nothing here reads a key back.
 */
import { isAbsolute, join, textToB64, writeFile } from "./fs";
import { HCODEX_DEFAULT_PROVIDER } from "./models";
import { sh } from "./proxies";
import { rpc } from "./rpc";
import type { ServerInfo } from "./transport";
import type { JsonValue } from "../protocol/serde_json/JsonValue";
import type { ConfigEdit } from "../protocol/v2/ConfigEdit";
import type { ConfigReadResponse } from "../protocol/v2/ConfigReadResponse";
import type { ModelListResponse } from "../protocol/v2/ModelListResponse";
import type { ModelProviderConfigWriteResponse } from "../protocol/v2/ModelProviderConfigWriteResponse";
import type { ModelProviderListResponse } from "../protocol/v2/ModelProviderListResponse";
import type { ModelProviderSummary } from "../protocol/v2/ModelProviderSummary";

const CREDENTIALS_DIR = "provider-credentials";
/** The hcodex subcommand that prints a stored key. */
const READER_ARG = "provider-credential";
const CHECK_TIMEOUT_MS = 8000;

export const NO_READER = "Pasting a key needs the path of the hcodex program, which is not known here.";
export const DEFAULT_STAYS = "This is the default provider. Make another one the default first: hcodex does not start when its default provider is gone.";

/** How a provider gets its key today. */
export type KeySource =
  | { kind: "none" }
  | { kind: "env"; name: string }
  /** In the credentials folder, put there by this app or by the terminal app. */
  | { kind: "stored" }
  /** Headers, a sign-in or a command of the user's own: nothing this app changes. */
  | { kind: "external" };

/** What a form asks for. `keep` leaves the provider's key as it is. */
export type KeyChoice = { kind: "none" } | { kind: "env"; name: string } | { kind: "paste"; key: string } | { kind: "keep" };

export type ProviderDraft = { name: string; baseUrl: string; key: KeyChoice };

/** The little this app takes from the config. The provider tables themselves can hold secrets and are not kept. */
export type ConfigFacts = {
  /** The provider a new session uses. */
  defaultId: string;
  model: string | null;
  /** Providers whose key is in the credentials folder. */
  stored: string[];
  /** The command a provider already reads a stored key with. */
  reader: string | null;
};

/** Where keys are stored, and the hcodex program that reads them back (null when none is known). */
export type KeyStore = { home: string; reader: string | null };

/**
 * `keyError` says why the key part of a save failed after the provider itself was saved.
 * `keyLeft` says why the file of a stored key is still there after the provider stopped using it.
 */
export type Saved = { provider: ModelProviderSummary; keyError: string | null; keyLeft?: string | null };

export type ModelCheck = { models: string[] } | { error: string };

/** The ids hcodex reads a stored key for. Any other id must never become part of a file path. */
export const isCredentialId = (id: string) => /^[A-Za-z0-9_-]+$/.test(id);

export const isEnvName = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);

/** The server's own rule for a base URL: http(s), a host, and no credentials, query or fragment. */
export function isEndpoint(text: string): boolean {
  if (/[?#]/.test(text)) return false;
  try {
    const url = new URL(text);
    return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** An error's text with the key taken out, as it was typed and as it was sent. */
function withoutKey(e: unknown, key: string): string {
  let text = message(e);
  for (const secret of new Set([key, key.trim(), textToB64(key.trim())])) {
    if (secret) text = text.split(secret).join("…");
  }
  return text;
}

const isTable = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Null for a provider that is not a custom one: its sign-in is not a key. */
export function keySource(provider: ModelProviderSummary, stored: readonly string[]): KeySource | null {
  if (provider.settings.type !== "customGateway") return null;
  const { auth } = provider.settings;
  if (auth.mode === "none") return { kind: "none" };
  if (auth.mode === "environmentVariable") return { kind: "env", name: auth.envKey };
  return stored.includes(provider.id) ? { kind: "stored" } : { kind: "external" };
}

export async function readConfigFacts(cwd: string): Promise<ConfigFacts> {
  const { config } = await rpc.request<ConfigReadResponse>("config/read", { cwd, excludeOrigins: true });
  const stored: string[] = [];
  let reader: string | null = null;
  const tables: unknown = config.model_providers;
  for (const [id, table] of isTable(tables) ? Object.entries(tables) : []) {
    const auth = isTable(table) ? table.auth : null;
    if (!isTable(auth) || typeof auth.command !== "string" || !auth.command || !Array.isArray(auth.args) || auth.args[0] !== READER_ARG) continue;
    reader ??= auth.command;
    if (auth.args[1] === id) stored.push(id);
  }
  return { defaultId: config.model_provider ?? HCODEX_DEFAULT_PROVIDER, model: config.model ?? null, stored, reader };
}

/** The hcodex program to read stored keys with: the one the app started, else one a provider already uses. */
export async function credentialReader(facts: ConfigFacts | null): Promise<string | null> {
  let info: ServerInfo | null = null;
  try {
    // Hands back the server that is already running; it starts nothing.
    info = await rpc.start();
  } catch {
    // Nothing to take from a server that is not there.
  }
  // Over a WebSocket there is no program of the app's own: the "binary" is the server's address, and the pid 0.
  if (info && info.pid > 0 && isAbsolute(info.codex_bin)) return info.codex_bin;
  return facts?.reader ?? null;
}

const credentialFile = (home: string, id: string) => join(join(home, CREDENTIALS_DIR), `${id}.token`);

const removeKeyFile = (home: string, id: string) => rpc.request("fs/remove", { path: credentialFile(home, id), recursive: false, force: true });

/** Whether something is at `path`. What cannot be looked at counts as not there. */
const exists = (path: string) =>
  rpc.request("fs/getMetadata", { path }).then(
    () => true,
    () => false,
  );

/**
 * Writes `key` to the provider's key file. The file is never readable by other users, not even
 * for a moment, and a key that is already there stays until the new one takes its place.
 */
export async function storeKey(home: string, id: string, key: string): Promise<void> {
  if (!isCredentialId(id)) throw new Error(`No key can be stored for "${id}": its id may only have letters, digits, - and _.`);
  const secret = key.trim();
  if (!secret) throw new Error("The key is empty.");
  const file = credentialFile(home, id);
  // hcodex refuses to read a key file that others can read. A home that is not a unix path is
  // on Windows, where the profile folder is the user's alone.
  const close = async () => {
    if (!home.startsWith("/")) return;
    const r = await sh('chmod 600 "$1"', [file]);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `chmod exited with ${r.exitCode}`);
  };
  try {
    await rpc.request("fs/createDirectory", { path: join(home, CREDENTIALS_DIR), recursive: true });
    if (await exists(file)) {
      // The key in it is in use. Emptying the file first would leave the provider with no key
      // at all if a later step failed.
      await close();
      await writeFile(file, secret);
      return;
    }
    // A new file can be read by everyone on the machine. It is made empty and closed to them
    // before the key goes in.
    await writeFile(file, "");
    try {
      await close();
      await writeFile(file, secret);
    } catch (e) {
      // An empty key file is not left behind: it would be read as a key.
      await removeKeyFile(home, id).catch(() => {});
      throw e;
    }
  } catch (e) {
    throw new Error(withoutKey(e, key));
  }
}

const providerPath = (id: string, field?: string) => `model_providers."${id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"${field ? `.${field}` : ""}`;
const edit = (keyPath: string, value: JsonValue): ConfigEdit => ({ keyPath, value, mergeStrategy: "replace" });

/** Stores the first key of a provider and points the provider at it; a key the provider does not use is taken away again. */
async function storeFirstKey(store: KeyStore, id: string, key: string): Promise<string | null> {
  if (!store.reader) return NO_READER;
  try {
    // Leaves no file of its own behind when it fails.
    await storeKey(store.home, id, key);
  } catch (e) {
    return withoutKey(e, key);
  }
  try {
    await rpc.request("config/batchWrite", {
      edits: [
        // A provider's `auth` cannot stand next to a variable or a token of its own.
        edit(providerPath(id, "env_key"), null),
        edit(providerPath(id, "experimental_bearer_token"), null),
        edit(providerPath(id, "auth"), null),
        edit(providerPath(id, "auth.command"), store.reader),
        edit(providerPath(id, "auth.args"), [READER_ARG, id]),
      ],
    });
    return null;
  } catch (e) {
    if (isCredentialId(id)) await removeKeyFile(store.home, id).catch(() => {});
    return withoutKey(e, key);
  }
}

/** Takes a provider off its stored key, onto a variable or onto no key, and deletes the key once nothing points at it. */
async function dropStoredKey(home: string, id: string, envName: string | null): Promise<{ keyError: string | null; keyLeft: string | null }> {
  try {
    await rpc.request("config/batchWrite", { edits: [edit(providerPath(id, "auth"), null), ...(envName ? [edit(providerPath(id, "env_key"), envName)] : [])] });
  } catch (e) {
    return { keyError: message(e), keyLeft: null };
  }
  if (!isCredentialId(id)) return { keyError: null, keyLeft: null };
  // The provider is off the key by now: a file that will not go is a key left lying about,
  // not a change that did not happen.
  return removeKeyFile(home, id).then(
    () => ({ keyError: null, keyLeft: null }),
    (e) => ({ keyError: null, keyLeft: message(e) }),
  );
}

/** Creates a provider. The server derives its id from the name. */
export async function addProvider(store: KeyStore, draft: ProviderDraft): Promise<Saved> {
  const { key } = draft;
  if (key.kind === "paste" && !store.reader) throw new Error(NO_READER);
  const { provider } = await rpc.request<ModelProviderConfigWriteResponse>("modelProvider/config/write", {
    settings: { type: "customGateway", name: draft.name.trim(), baseUrl: draft.baseUrl.trim(), ...(key.kind === "env" ? { envKey: key.name.trim() } : {}) },
  });
  return { provider, keyError: key.kind === "paste" ? await storeFirstKey(store, provider.id, key.key) : null };
}

/** Sends what differs from `current`, and nothing when nothing does. */
export async function editProvider(store: KeyStore, current: { provider: ModelProviderSummary; source: KeySource }, draft: ProviderDraft): Promise<Saved> {
  const { source } = current;
  const { key } = draft;
  const { id } = current.provider;
  const name = draft.name.trim();
  const baseUrl = draft.baseUrl.trim();
  const envName = key.kind === "env" ? key.name.trim() : null;
  const leavesStoredKey = source.kind === "stored" && (key.kind === "none" || key.kind === "env");
  // The server checks a variable's name, but refuses to set one next to a stored key: that write goes around it.
  if (leavesStoredKey && envName !== null && !isEnvName(envName)) throw new Error("Invalid API key environment variable name.");

  const patch: { name?: string; baseUrl?: string; envKey?: string | null } = {};
  if (name !== current.provider.name) patch.name = name;
  if (baseUrl !== (current.provider.baseUrl ?? "")) patch.baseUrl = baseUrl;
  if (source.kind === "none" || source.kind === "env") {
    if (envName !== null && !(source.kind === "env" && source.name === envName)) patch.envKey = envName;
    if (key.kind === "none" && source.kind === "env") patch.envKey = null;
  }
  let provider = current.provider;
  if (Object.keys(patch).length) {
    const written = await rpc.request<ModelProviderConfigWriteResponse>("modelProvider/config/write", { settings: { type: "customGateway", providerId: id, ...patch } });
    provider = written.provider;
  }

  if (key.kind === "paste" && source.kind === "stored") {
    const keyError = await storeKey(store.home, id, key.key).then(
      () => null,
      (e) => message(e),
    );
    return { provider, keyError };
  }
  if (key.kind === "paste" && source.kind !== "external") return { provider, keyError: await storeFirstKey(store, id, key.key) };
  if (leavesStoredKey) return { provider, ...(await dropStoredKey(store.home, id, envName)) };
  return { provider, keyError: null };
}

/**
 * Clears the provider from the config, then deletes the key stored under its id, if there is
 * one: whether there is cannot always be told (the config may not have been readable), and a
 * key of a provider that is gone is of no use to anyone but a thief. The profile file
 * `<id>.config.toml` stays: the user may have edited it.
 */
export async function removeProvider(home: string, id: string): Promise<{ keyError: string | null }> {
  // Asked again here: the terminal app, or another window, may have changed the default since the page loaded.
  const { defaultProviderId } = await rpc.request<ModelProviderListResponse>("modelProvider/list", {});
  if (defaultProviderId === id) throw new Error(DEFAULT_STAYS);
  await rpc.request("config/value/write", edit(providerPath(id), null));
  if (!isCredentialId(id)) return { keyError: null };
  return removeKeyFile(home, id).then(
    () => ({ keyError: null }),
    (e) => ({ keyError: message(e) }),
  );
}

/** Sets `model_provider`. The configured `model` is left as it is: `setModel` is what moves it. */
export async function makeDefault(id: string): Promise<void> {
  await rpc.request("modelProvider/default/set", { providerId: id });
}

/** Sets `model`, the model a new session starts on. */
export async function setModel(model: string): Promise<void> {
  await rpc.request("config/value/write", edit("model", model));
}

/**
 * Whether the provider answers: its models, or why it could not list them. A provider may
 * repeat the key it was sent in its error; `pastedKey` is taken out of it.
 */
export async function checkModels(id: string, pastedKey = ""): Promise<ModelCheck> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const listed = await Promise.race([
      rpc.request<ModelListResponse>("model/list", { modelProvider: id, includeHidden: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), CHECK_TIMEOUT_MS);
      }),
    ]);
    return { models: listed.data.map((m) => m.model) };
  } catch (e) {
    return { error: withoutKey(e, pastedKey) };
  } finally {
    clearTimeout(timer);
  }
}
