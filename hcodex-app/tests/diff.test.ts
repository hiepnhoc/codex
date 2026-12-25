import { describe, expect, it } from "vitest";
import { changeAsDiff, diffStats, parseDiff, type DiffLine } from "../src/lib/diff";

const MODIFIED = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,4 @@ function head() {",
  " keep",
  "-old",
  "+new",
  "+extra",
  " tail",
  "@@ -40 +41 @@",
  "-last",
  "+LAST",
  "",
].join("\n");

/** `kind old new text`, one string per line: short enough to compare a whole hunk by eye. */
const brief = (lines: DiffLine[]) => lines.map((l) => `${l.kind} ${l.oldNo ?? "-"} ${l.newNo ?? "-"} ${l.text}`);

describe("parseDiff", () => {
  it("returns no file for empty text or text without a diff header", () => {
    expect(parseDiff("")).toEqual([]);
    expect(parseDiff("warning: something\n+not a diff\n")).toEqual([]);
  });

  it("reads path, status and added/removed counts of a modified file", () => {
    const [file, ...rest] = parseDiff(MODIFIED);
    expect(rest).toEqual([]);
    expect(file).toMatchObject({ path: "src/a.ts", status: "modified", added: 3, removed: 2 });
  });

  it("numbers context, removed and added lines from the hunk header", () => {
    expect(brief(parseDiff(MODIFIED)[0].lines)).toEqual([
      "hunk - - function head() {",
      "ctx 1 1 keep",
      "del 2 - old",
      "add - 2 new",
      "add - 3 extra",
      "ctx 3 4 tail",
      // A header without counts (`@@ -40 +41 @@`) restarts the numbering all the same.
      "hunk - - ",
      "del 40 - last",
      "add - 41 LAST",
    ]);
  });

  it("marks a file as added from `new file mode`", () => {
    const text = "diff --git a/new.txt b/new.txt\nnew file mode 100644\nindex 0000000..3b18e51\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+hello\n+world\n";
    const [file] = parseDiff(text);
    expect(file).toMatchObject({ path: "new.txt", status: "added", added: 2, removed: 0 });
    expect(brief(file.lines)).toEqual(["hunk - - ", "add - 1 hello", "add - 2 world"]);
  });

  it("marks a file as deleted from `deleted file mode` and keeps its path", () => {
    const text = "diff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-one\n-two\n";
    const [file] = parseDiff(text);
    expect(file).toMatchObject({ path: "gone.txt", status: "deleted", added: 0, removed: 2 });
    expect(brief(file.lines)).toEqual(["hunk - - ", "del 1 - one", "del 2 - two"]);
  });

  it("takes the new name of a renamed file, and a path with spaces whole", () => {
    expect(parseDiff("diff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts\n")[0].path).toBe("new.ts");
    expect(parseDiff("diff --git a/my notes.md b/my notes.md\n--- a/my notes.md\n+++ b/my notes.md\n@@ -1 +1 @@\n-a\n+b\n")[0].path).toBe("my notes.md");
  });

  // As git wrote it for a real file of that name: a tab ends a name that has a blank in it.
  it("drops the tab git puts after a name with a blank in it", () => {
    const text = "diff --git a/ghi chú.txt b/ghi chú.txt\nindex 7898192..0f7bc76 100644\n--- a/ghi chú.txt\t\n+++ b/ghi chú.txt\t\n@@ -1 +1,2 @@\n a\n+c\n";
    expect(parseDiff(text)[0]).toMatchObject({ path: "ghi chú.txt", status: "modified", added: 1, removed: 0 });
  });

  it("keeps the whole path of a deleted file whose folder is named `a b`", () => {
    const text = "diff --git a/a b/c.txt b/a b/c.txt\ndeleted file mode 100644\n--- a/a b/c.txt\t\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n";
    expect(parseDiff(text)[0]).toMatchObject({ path: "a b/c.txt", status: "deleted" });
  });

  it("splits several files and keeps their order", () => {
    const text = MODIFIED + "diff --git a/b.md b/b.md\n--- a/b.md\n+++ b/b.md\n@@ -1 +1,2 @@\n one\n+two\n";
    expect(parseDiff(text).map((f) => [f.path, f.added, f.removed])).toEqual([
      ["src/a.ts", 3, 2],
      ["b.md", 1, 0],
    ]);
  });

  it("counts a changed line that itself starts with dashes or pluses as a change, not as a header", () => {
    const text = "diff --git a/list.md b/list.md\n--- a/list.md\n+++ b/list.md\n@@ -1,2 +1,2 @@\n--- old rule\n+++ b/not-a-path\n same\n";
    const [file] = parseDiff(text);
    expect(file.path).toBe("list.md");
    expect(brief(file.lines)).toEqual(["hunk - - ", "del 1 - -- old rule", "add - 1 ++ b/not-a-path", "ctx 2 2 same"]);
  });

  it("skips the `\\ No newline at end of file` marker without shifting line numbers", () => {
    const text = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-a\n\\ No newline at end of file\n+b\n c\n";
    expect(brief(parseDiff(text)[0].lines)).toEqual(["hunk - - ", "del 1 - a", "add - 1 b", "ctx 2 2 c"]);
  });

  it("hands back the same parsed files while the text has not changed", () => {
    const first = parseDiff(MODIFIED);
    expect(parseDiff(MODIFIED)).toBe(first);
  });

  it("parses again once another diff was read in between", () => {
    const first = parseDiff(MODIFIED);
    const other = parseDiff("diff --git a/z b/z\n");
    expect(other.map((f) => f.path)).toEqual(["z"]);
    const again = parseDiff(MODIFIED);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });
});

describe("diffStats", () => {
  it("is all zero for no files", () => {
    expect(diffStats([])).toEqual({ files: 0, added: 0, removed: 0 });
  });

  it("adds up the files' counts", () => {
    const files = parseDiff(MODIFIED + "diff --git a/b.md b/b.md\n--- a/b.md\n+++ b/b.md\n@@ -1 +1,2 @@\n one\n+two\n");
    expect(diffStats(files)).toEqual({ files: 2, added: 4, removed: 2 });
  });
});

describe("changeAsDiff", () => {
  it("returns a complete diff untouched, whatever the kind", () => {
    expect(changeAsDiff("src/a.ts", "update", MODIFIED)).toBe(MODIFIED);
    expect(changeAsDiff("src/a.ts", "add", MODIFIED)).toBe(MODIFIED);
  });

  it("puts a file header on the bare hunks of an edit", () => {
    const [file, ...rest] = parseDiff(changeAsDiff("src/a.ts", "update", "@@ -3,2 +3,2 @@\n ctx\n-a\n+b\n"));
    expect(rest).toEqual([]);
    expect(file).toMatchObject({ path: "src/a.ts", status: "modified", added: 1, removed: 1 });
    expect(brief(file.lines)).toEqual(["hunk - - ", "ctx 3 3 ctx", "del 4 - a", "add - 4 b"]);
  });

  it("does not repeat the ---/+++ lines when the edit already has them", () => {
    const text = changeAsDiff("src/a.ts", "update", "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n");
    expect(text.startsWith("diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n")).toBe(true);
    expect(text.match(/^--- /gm)).toHaveLength(1);
    expect(parseDiff(text)[0]).toMatchObject({ path: "src/a.ts", added: 1, removed: 1 });
  });

  it("turns the content of a created file into added lines numbered from 1", () => {
    const [file] = parseDiff(changeAsDiff("notes/todo.md", "add", "first\nsecond\n"));
    expect(file).toMatchObject({ path: "notes/todo.md", status: "added", added: 2, removed: 0 });
    expect(brief(file.lines)).toEqual(["hunk - - ", "add - 1 first", "add - 2 second"]);
  });

  it("counts the same lines with or without a final newline", () => {
    const withNewline = parseDiff(changeAsDiff("a.txt", "add", "x\ny\n"))[0];
    const without = parseDiff(changeAsDiff("a.txt", "add", "x\ny"))[0];
    expect(without.added).toBe(2);
    expect(without.lines).toEqual(withNewline.lines);
  });

  it("keeps blank lines and lines starting with - or + of a created file as added lines", () => {
    const [file] = parseDiff(changeAsDiff("list.md", "add", "- item\n\n+ plus\n"));
    expect(file).toMatchObject({ added: 3, removed: 0 });
    expect(brief(file.lines)).toEqual(["hunk - - ", "add - 1 - item", "add - 2 ", "add - 3 + plus"]);
  });

  it("makes an empty created file a new file with no lines", () => {
    const [file] = parseDiff(changeAsDiff("empty.txt", "add", ""));
    expect(file).toMatchObject({ path: "empty.txt", status: "added", added: 0, removed: 0 });
  });

  it("turns the content of a deleted file into removed lines numbered from 1", () => {
    const [file] = parseDiff(changeAsDiff("old.txt", "delete", "one\ntwo\n"));
    expect(file).toMatchObject({ path: "old.txt", status: "deleted", added: 0, removed: 2 });
    expect(brief(file.lines)).toEqual(["hunk - - ", "del 1 - one", "del 2 - two"]);
  });

  it("writes hunk ranges that say how many lines the file has", () => {
    expect(changeAsDiff("a.txt", "add", "x\ny\nz\n")).toContain("\n@@ -0,0 +1,3 @@\n");
    expect(changeAsDiff("a.txt", "delete", "x\ny\n")).toContain("\n@@ -1,2 +0,0 @@\n");
  });

  it("keeps a Windows path as the file's path", () => {
    const [file] = parseDiff(changeAsDiff("C:\\work\\app\\src\\main.rs", "add", "fn main() {}\n"));
    expect(file).toMatchObject({ path: "C:\\work\\app\\src\\main.rs", status: "added", added: 1 });
  });
});
