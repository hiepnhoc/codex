/** Thin wrappers over app-server `fs/*` (experimental API). */
import { rpc } from "./rpc";
import type { FsGetMetadataResponse } from "../protocol/v2/FsGetMetadataResponse";
import type { FsReadDirectoryResponse } from "../protocol/v2/FsReadDirectoryResponse";
import type { FsReadFileResponse } from "../protocol/v2/FsReadFileResponse";
import type { FsReadDirectoryEntry } from "../protocol/v2/FsReadDirectoryEntry";

export type DirEntry = FsReadDirectoryEntry;

export function b64ToText(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function textToB64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function readDir(path: string): Promise<DirEntry[]> {
  const res = await rpc.request<FsReadDirectoryResponse>("fs/readDirectory", { path });
  return res.entries
    .filter((e) => e.fileName !== ".git" && e.fileName !== "node_modules" && e.fileName !== "target")
    .sort((a, b) => (a.isDirectory === b.isDirectory ? a.fileName.localeCompare(b.fileName) : a.isDirectory ? -1 : 1));
}

export async function readFile(path: string): Promise<string> {
  const res = await rpc.request<FsReadFileResponse>("fs/readFile", { path });
  return b64ToText(res.dataBase64);
}

/** A larger file is not opened: the editor and the line it would travel in both choke on it. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** `readOnly` says why the app must not write the file back; null when it may. */
export type TextFile = { text: string; bom: boolean; readOnly: string | null };

const startsWith = (bytes: Uint8Array, ...head: number[]) => head.every((b, i) => bytes[i] === b);

/**
 * The text of a file, and whether saving that text gives the same file back. Anything that is
 * not plain UTF-8 can be looked at only: written back, every byte the text does not stand for
 * would be lost.
 */
export function decodeFile(bytes: Uint8Array): TextFile {
  const utf16 = startsWith(bytes, 0xff, 0xfe) ? "utf-16le" : startsWith(bytes, 0xfe, 0xff) ? "utf-16be" : null;
  if (utf16) return { text: new TextDecoder(utf16).decode(bytes), bom: false, readOnly: "It is UTF-16 text, which the app shows but cannot save." };
  const bom = startsWith(bytes, 0xef, 0xbb, 0xbf);
  // Takes the mark away, as an editor should not show it.
  if (bytes.includes(0)) return { text: new TextDecoder().decode(bytes), bom, readOnly: "It is a binary file: it has zero bytes in it." };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bom, readOnly: null };
  } catch {
    return { text: new TextDecoder().decode(bytes), bom, readOnly: "It is not UTF-8 text: what cannot be read is shown as \uFFFD." };
  }
}

const megabytes = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Reads a file for the editor. Rejects with a reason a person can read. */
export async function readTextFile(path: string, limit = MAX_FILE_BYTES): Promise<TextFile> {
  const tooLarge = (size: number) => new Error(`it is ${megabytes(size)} large, and the app opens files of up to ${megabytes(limit)}`);
  if (limit !== Infinity) {
    // Asked first, so that a huge file does not travel here only to be turned away.
    const meta = await rpc.request<FsGetMetadataResponse>("fs/getMetadata", { path }).catch(() => null);
    if (meta?.isDirectory) throw new Error("it is a folder");
    if (meta?.sizeBytes != null && meta.sizeBytes > limit) throw tooLarge(meta.sizeBytes);
  }
  const bytes = b64ToBytes((await rpc.request<FsReadFileResponse>("fs/readFile", { path })).dataBase64);
  // An older server does not say how large a file is.
  if (bytes.length > limit) throw tooLarge(bytes.length);
  return decodeFile(bytes);
}

export async function writeFile(path: string, text: string): Promise<void> {
  await rpc.request("fs/writeFile", { path, dataBase64: textToB64(text) });
}

export async function watch(watchId: string, path: string): Promise<void> {
  await rpc.request("fs/watch", { watchId, path });
}

export async function unwatch(watchId: string): Promise<void> {
  await rpc.request("fs/unwatch", { watchId }).catch(() => {});
}

/**
 * A path below `dir`. The host may be Windows (`C:\work`): a folder that already ends with
 * either separator gets none added, and `/` is what is added otherwise. Windows takes it, and
 * the paths of a diff or of `git ls-files` use it there too, so the two kinds compare equal.
 */
export function join(dir: string, name: string) {
  return /[\\/]$/.test(dir) ? dir + name : `${dir}/${name}`;
}

const WORKSPACE_KEY = "hcodex.workspace";

/** Keeps the workspace for the next start of the app. */
export function rememberWorkspace(dir: string) {
  try {
    localStorage.setItem(WORKSPACE_KEY, dir);
  } catch {
    // No storage: the next start falls back to the home folder.
  }
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await rpc.request<FsGetMetadataResponse>("fs/getMetadata", { path })).isDirectory;
  } catch {
    return false;
  }
}

/**
 * The folder the app opens in. `started` is where it was started, when that names a project
 * (a terminal inside one, `HCODEX_APP_CWD`). A start from the Dock, the Start menu or an
 * installer's shortcut names none: then it is the workspace of last time, if that folder is
 * still there, and else the folder the hcodex home is in, which is the user's own.
 */
export async function startFolder(started: string, codexHome: string): Promise<string> {
  if (started) return started;
  let last: string | null = null;
  try {
    last = localStorage.getItem(WORKSPACE_KEY);
  } catch {
    // No storage.
  }
  if (last && (await isFolder(last))) return last;
  return dirname(codexHome) || codexHome;
}

/**
 * One spelling per folder or file, for comparing two paths and nothing else: the app joins with
 * `/`, the server answers in the host's own form (`C:\work\src`), and a person types either.
 * Separators become `/`, one at the end goes (a root keeps its own), and a path with a drive
 * letter or a `\\host\share` loses its case, as Windows compares them. Open the original path.
 */
export function pathKey(p: string) {
  // The two that start `\\host\share` stay two.
  const slashed = p.replace(/\\/g, "/").replace(/(?!^)\/+/g, "/");
  const windows = /^[A-Za-z]:/.test(slashed) || slashed.startsWith("//");
  const trimmed = slashed.length > 1 ? slashed.replace(/\/$/, "") : slashed;
  // `C:` alone would be the drive's current folder, not its root.
  const rooted = /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}/` : trimmed;
  return windows ? rooted.toLowerCase() : rooted;
}

/** Whether two paths name the same folder or file, however each is spelled. */
export const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);

/** Whether a path names its own root: `/x`, `C:\x`, `C:/x` or `\\host\share`. */
export function isAbsolute(p: string) {
  return /^(?:[\\/]|[A-Za-z]:[\\/])/.test(p);
}

/**
 * `path` as the file tree writes it. A relative path is taken from `dir`. An absolute one below
 * `dir` is written again the way `join` builds it (`C:\work\src\a.ts` becomes `C:\work/src/a.ts`),
 * so a path out of a patch and the same file in the tree compare equal; drive letters compare
 * without case. Any other absolute path is returned as it came.
 */
export function resolveIn(dir: string, path: string) {
  if (!isAbsolute(path)) return join(dir, path);
  const slashed = (s: string) => s.replace(/\\/g, "/");
  const base = slashed(dir).replace(/\/$/, "");
  const full = slashed(path);
  const drive = /^[A-Za-z]:/.test(full);
  const below = drive ? full.toLowerCase().startsWith(`${base.toLowerCase()}/`) : full.startsWith(`${base}/`);
  return below ? join(dir, full.slice(base.length + 1)) : path;
}

/** The folder a path is in, whichever separator the host uses; `""` when it has none. */
export function dirname(p: string) {
  return p.slice(0, Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"), 0));
}

/** The last part of a path, whichever separator the host uses. */
export function basename(p: string) {
  return p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);
}

const EXT_LANG: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", md: "markdown", css: "css", scss: "scss", html: "html", rs: "rust", py: "python", go: "go",
  toml: "ini", yaml: "yaml", yml: "yaml", sh: "shell", zsh: "shell", bash: "shell", sql: "sql", java: "java",
  kt: "kotlin", c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", rb: "ruby", php: "php", swift: "swift",
  xml: "xml", dockerfile: "dockerfile", lua: "lua", diff: "diff",
};

export function languageFor(path: string): string {
  const name = basename(path).toLowerCase();
  if (name === "dockerfile") return "dockerfile";
  const ext = name.includes(".") ? name.split(".").pop()! : "";
  // Own keys only: `x.constructor` must not find Object.prototype's.
  return Object.prototype.hasOwnProperty.call(EXT_LANG, ext) ? EXT_LANG[ext] : "plaintext";
}
