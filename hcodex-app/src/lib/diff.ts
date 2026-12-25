/** Unified diff text as one entry per file. */

export type DiffLine = { kind: "add" | "del" | "ctx" | "hunk"; text: string; oldNo: number | null; newNo: number | null };
export type FileStatus = "added" | "deleted" | "modified";
export type FileDiff = { path: string; status: FileStatus; added: number; removed: number; lines: DiffLine[] };

/**
 * The path of a `diff --git a/<path> b/<path>` header. A path may itself hold " b/", so the
 * two halves are measured, not searched for; a rename, whose halves differ, gets its path from
 * the `+++` line that follows.
 */
function headerPath(rest: string): string {
  const length = (rest.length - 5) / 2;
  if (Number.isInteger(length) && length > 0) {
    const path = rest.slice(2, 2 + length);
    if (rest === `a/${path} b/${path}`) return path;
  }
  const match = / b\/(.+)$/.exec(rest);
  return match ? match[1] : rest;
}

function parse(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  let file: FileDiff | null = null;
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      file = { path: headerPath(raw.slice(11)), status: "modified", added: 0, removed: 0, lines: [] };
      files.push(file);
      inHunk = false;
      continue;
    }
    if (!file) continue;
    if (!inHunk) {
      if (raw.startsWith("new file mode")) file.status = "added";
      else if (raw.startsWith("deleted file mode")) file.status = "deleted";
      // git ends the name with a tab when it has a blank in it.
      else if (raw.startsWith("+++ b/")) file.path = raw.slice(6).replace(/\t$/, "");
    }
    if (raw.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
      oldNo = match ? Number(match[1]) : 0;
      newNo = match ? Number(match[2]) : 0;
      inHunk = true;
      file.lines.push({ kind: "hunk", text: match?.[3].trim() ?? "", oldNo: null, newNo: null });
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith("+")) {
      file.added++;
      file.lines.push({ kind: "add", text: raw.slice(1), oldNo: null, newNo: newNo++ });
    } else if (raw.startsWith("-")) {
      file.removed++;
      file.lines.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++, newNo: null });
    } else if (raw.startsWith(" ")) {
      file.lines.push({ kind: "ctx", text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return files;
}

// The pane's tab strip, the launcher and the Changes view all read the same diff: parse it once.
let last: { text: string; files: FileDiff[] } | null = null;

export function parseDiff(diff: string): FileDiff[] {
  if (last?.text !== diff) last = { text: diff, files: parse(diff) };
  return last.files;
}

export type DiffStats = { files: number; added: number; removed: number };

export function diffStats(files: FileDiff[]): DiffStats {
  return { files: files.length, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) };
}

/**
 * One file of a `fileChange` item as a diff `parseDiff` reads. For an edit the server sends
 * hunks only, so it gets a header. For a created or deleted file it sends the file's content,
 * not a diff: every line becomes an added or a removed line.
 */
export function changeAsDiff(path: string, kind: "add" | "delete" | "update", diff: string): string {
  if (diff.startsWith("diff --git ")) return diff;
  const head = `diff --git a/${path} b/${path}\n`;
  const names = `--- a/${path}\n+++ b/${path}\n`;
  if (kind === "update") return diff.startsWith("---") ? `${head}${diff}` : `${head}${names}${diff}`;
  const text = diff.endsWith("\n") ? diff.slice(0, -1) : diff;
  const lines = text === "" ? [] : text.split("\n");
  const add = kind === "add";
  const range = add ? `@@ -0,0 +1,${lines.length} @@` : `@@ -1,${lines.length} +0,0 @@`;
  const mode = add ? "new file mode 100644\n" : "deleted file mode 100644\n";
  return `${head}${mode}${names}${range}\n${lines.map((l) => (add ? "+" : "-") + l).join("\n")}`;
}
