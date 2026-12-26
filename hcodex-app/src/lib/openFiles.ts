/** The files open in the editor: reading one, keeping it in step with the disk, and saving it. */
import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { askUser } from "./dialog";
import { basename, pathKey, readTextFile, samePath, unwatch, watch, writeFile } from "./fs";
import { rpc } from "./rpc";
import { onWorkDone } from "./workDone";
import type { FsChangedNotification } from "../protocol/v2/FsChangedNotification";

/** `saved` is the text on disk as far as the app knows; `content` is the text in the editor. */
export type OpenFile = {
  path: string;
  content: string;
  saved: string;
  /** The file starts with a UTF-8 byte order mark, which the editor does not show and a save puts back. */
  bom?: boolean;
  /** Why the file can only be read here. */
  readOnly?: string;
  /** Somebody else changed the file on disk while it has edits here. */
  stale?: boolean;
  /** A line to go to. `seq` tells one request from the next for the same line. */
  reveal?: { line: number; seq: number };
};

type SetFiles = Dispatch<SetStateAction<OpenFile[]>>;

export const isDirty = (f: OpenFile) => f.content !== f.saved;

/** What was read as an open file without edits. Only what is out of the ordinary is written down. */
function fresh(path: string, read: Awaited<ReturnType<typeof readTextFile>>): OpenFile {
  return { path, content: read.text, saved: read.text, ...(read.bom ? { bom: true } : {}), ...(read.readOnly ? { readOnly: read.readOnly } : {}) };
}

/** Reads a file for the editor. Rejects with a reason a person can read. */
export async function readOpenFile(path: string): Promise<OpenFile> {
  return fresh(path, await readTextFile(path));
}

// ---------------------------------------------------------------- the disk

/** Keeps a watch of the server on each of `paths`, and on nothing else. */
export function useWatches(prefix: string, paths: string[]) {
  const watched = useRef(new Set<string>());
  const wanted = paths.join("\n");
  useEffect(() => {
    const want = new Set(wanted ? wanted.split("\n") : []);
    for (const path of [...watched.current]) {
      if (want.has(path)) continue;
      watched.current.delete(path);
      void unwatch(prefix + path);
    }
    for (const path of want) {
      if (watched.current.has(path)) continue;
      watched.current.add(path);
      // Something that cannot be watched is still read again after every step of an agent.
      watch(prefix + path, path).catch(() => watched.current.delete(path));
    }
  }, [prefix, wanted]);
  useEffect(() => {
    const all = watched.current;
    return () => {
      for (const path of all) void unwatch(prefix + path);
      all.clear();
    };
  }, [prefix]);
}

/** Several steps in a row are followed by one reading. */
const SETTLE_MS = 200;

/**
 * Keeps the open files in step with the disk, so what an agent writes shows up at once. A file
 * without edits takes the text on disk; one with edits keeps them and is marked `stale`.
 */
export function useReloadOnChange(files: OpenFile[], setFiles: SetFiles) {
  const filesRef = useRef(files);
  filesRef.current = files;
  useWatches("ide-file:", files.map((f) => f.path));
  useEffect(() => {
    const reread = async (which: OpenFile[]) => {
      const disk = new Map<string, OpenFile>();
      await Promise.all(
        which.map(async (f) => {
          try {
            disk.set(f.path, await readOpenFile(f.path));
          } catch {
            // Deleted or unreadable: keep what is shown.
          }
        }),
      );
      if (disk.size) setFiles((now) => followDisk(now, disk));
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offWork = onWorkDone(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void reread(filesRef.current), SETTLE_MS);
    });
    const offChanged = rpc.onNotification("fs/changed", (p) => {
      const { changedPaths } = p as FsChangedNotification;
      // The server names a changed file its own way (`C:\work\a.ts`); the app opened `C:\work/a.ts`.
      const changed = new Set(changedPaths.map(pathKey));
      const touched = filesRef.current.filter((f) => changed.has(pathKey(f.path)));
      return touched.length ? reread(touched) : undefined;
    });
    return () => {
      clearTimeout(timer);
      offWork();
      offChanged();
    };
  }, [setFiles]);
}

/** The open files after some were read again. The list stays the same one when nothing changed. */
export function followDisk(files: OpenFile[], disk: Map<string, OpenFile>): OpenFile[] {
  let changed = false;
  const next = files.map((f) => {
    const now = disk.get(f.path);
    if (!now) return f;
    // Compared with the file as it is by now, not as it was when the reading began: the user
    // may have typed or saved meanwhile.
    if (now.content === f.saved && !!now.bom === !!f.bom) {
      if (!f.stale) return f;
      changed = true;
      return { ...f, stale: undefined };
    }
    // The same text on both sides is no edit any more, whoever wrote it.
    if (!isDirty(f) || now.content === f.content) {
      changed = true;
      return { ...now, reveal: f.reveal };
    }
    if (f.stale) return f;
    changed = true;
    return { ...f, stale: true };
  });
  return changed ? next : files;
}

// ---------------------------------------------------------------- saving

/**
 * The last write of this app to each file: from which text to which. A save pressed again before
 * the page has taken in the first one still holds the old `saved`, and what it then finds on
 * disk is the app's own doing, not a change somebody else made.
 */
const written = new Map<string, { from: string; to: string }>();

/**
 * Writes a file, after asking when the disk has something else than what was read. The answer is
 * what becomes of the open file, or null when the user called it off. Rejects when the file
 * cannot be written.
 */
export async function saveFile(file: OpenFile): Promise<((now: OpenFile) => OpenFile) | null> {
  const { path, content, saved } = file;
  const key = pathKey(path);
  // Whatever its size now. A file that is gone is written again, and one that cannot be read
  // says why when it cannot be written either.
  const disk = await readTextFile(path, Infinity).catch(() => null);
  const last = written.get(key);
  const mine = disk && (disk.text === saved || disk.text === content || (last?.from === saved && last.to === disk.text));
  if (disk && !mine) {
    const answer = await askUser({
      title: `${basename(path)} changed on disk`,
      text: "Another program or an agent wrote to this file after you opened it. Overwriting drops what it wrote; loading the file drops your edits.",
      choices: [
        { id: "load", label: "Load the file" },
        { id: "overwrite", label: "Overwrite", tone: "danger" },
      ],
    });
    if (answer === "load") return (now) => ({ ...fresh(now.path, disk), reveal: now.reveal });
    if (answer !== "overwrite") return null;
  }
  await writeFile(path, (file.bom ? "\uFEFF" : "") + content);
  written.set(key, { from: saved, to: content });
  return (now) => ({ ...now, saved: content, stale: undefined });
}

/** The list with one of its files replaced. */
export const patchFile = (files: OpenFile[], path: string, patch: (f: OpenFile) => OpenFile) => files.map((f) => (samePath(f.path, path) ? patch(f) : f));

/** The names of files for a sentence: all of a few, the first ones of many. */
export function fileNames(files: OpenFile[]): string {
  const names = files.map((f) => basename(f.path));
  return names.length <= 4 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}
