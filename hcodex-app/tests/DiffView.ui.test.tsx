// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "./dom";
import { DiffView, FileSection } from "../src/components/DiffView";
import type { DiffLine, FileDiff } from "../src/lib/diff";

/** A parsed file, for the tests of one section. */
const file = (over: Partial<FileDiff> = {}): FileDiff => ({ path: "src/lib/store.ts", status: "modified", added: 0, removed: 0, lines: [], ...over });

const line = (kind: DiffLine["kind"], text: string, oldNo: number | null = null, newNo: number | null = null): DiffLine => ({ kind, text, oldNo, newNo });

const EDIT = [
  "diff --git a/src/lib/store.ts b/src/lib/store.ts",
  "index 1111111..2222222 100644",
  "--- a/src/lib/store.ts",
  "+++ b/src/lib/store.ts",
  "@@ -10,4 +10,5 @@ export function titleOf(t: Thread) {",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const c = 4;",
  " ",
  " return a;",
].join("\n");

const CREATED = ["diff --git a/notes.md b/notes.md", "new file mode 100644", "--- /dev/null", "+++ b/notes.md", "@@ -0,0 +1,2 @@", "+# Ghi chú", "+Xin chào"].join("\n");

const DELETED = ["diff --git a/old/gone.txt b/old/gone.txt", "deleted file mode 100644", "--- a/old/gone.txt", "+++ /dev/null", "@@ -1,1 +0,0 @@", "-bye"].join("\n");

const BINARY = ["diff --git a/logo.png b/logo.png", "index 1111111..2222222 100644", "Binary files a/logo.png and b/logo.png differ"].join("\n");

/** One row of the diff body as `[class, old number, new number, text]`. */
const rows = (root: ParentNode) =>
  Array.from(root.querySelectorAll(".diff-line")).map((row) => [row.className.replace("diff-line ", ""), ...Array.from(row.children).map((c) => c.textContent)]);

describe("DiffView: what is not a diff", () => {
  it("shows text that has no file header as it is", () => {
    const { container } = render(<DiffView diff={"fatal: not a git repository\n"} />);
    const raw = container.querySelector("pre.diff-raw")!;
    expect(raw.textContent).toBe("fatal: not a git repository\n");
    expect(container.querySelector(".diff")).toBeNull();
  });

  it("shows an empty block for an empty diff", () => {
    const { container } = render(<DiffView diff="" />);
    expect(container.querySelector("pre.diff-raw")!.textContent).toBe("");
    expect(container.querySelector(".diff-summary")).toBeNull();
  });
});

describe("DiffView: summary", () => {
  it("counts one file in the singular, with its added and removed lines", () => {
    const { container } = render(<DiffView diff={EDIT} />);
    const summary = container.querySelector(".diff-summary")!;
    expect(summary.textContent).toBe("1 file changed+2-1");
    expect(summary.querySelector(".plus")!.textContent).toBe("+2");
    expect(summary.querySelector(".minus")!.textContent).toBe("-1");
  });

  it("adds up the lines of every file", () => {
    const { container } = render(<DiffView diff={[EDIT, CREATED, DELETED].join("\n")} />);
    expect(container.querySelector(".diff-summary")!.textContent).toBe("3 files changed+4-2");
    expect(container.querySelectorAll(".diff-file")).toHaveLength(3);
  });

  it("shows +0 and -0 for a diff without text changes", () => {
    const { container } = render(<DiffView diff={BINARY} />);
    expect(container.querySelector(".diff-summary")!.textContent).toBe("1 file changed+0-0");
  });

  it("renders the new diff when the text changes", () => {
    const { container, rerender } = render(<DiffView diff={EDIT} />);
    rerender(<DiffView diff={CREATED} />);
    expect(container.querySelector(".diff-summary")!.textContent).toBe("1 file changed+2-0");
    expect(container.querySelector(".diff-path")!.getAttribute("title")).toBe("notes.md");
    rerender(<DiffView diff="not a diff" />);
    expect(container.querySelector("pre.diff-raw")!.textContent).toBe("not a diff");
  });
});

describe("DiffView: one section per file", () => {
  it("shows each file's lines under its own header", () => {
    const { container } = render(<DiffView diff={[CREATED, DELETED].join("\n")} />);
    const [created, deleted] = Array.from(container.querySelectorAll(".diff-file"));
    expect(rows(created)).toEqual([
      ["hunk", "", "", "⋯"],
      ["add", "", "1", "# Ghi chú"],
      ["add", "", "2", "Xin chào"],
    ]);
    expect(rows(deleted)).toEqual([
      ["hunk", "", "", "⋯"],
      ["del", "1", "", "bye"],
    ]);
  });

  it("passes the path of the file to open, relative to the diff's root", () => {
    const onOpen = vi.fn();
    render(<DiffView diff={[EDIT, CREATED].join("\n")} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: "Open notes.md" }));
    fireEvent.click(screen.getByRole("button", { name: "Open src/lib/store.ts" }));
    expect(onOpen.mock.calls).toEqual([["notes.md"], ["src/lib/store.ts"]]);
  });

  it("has no open button for a deleted file", () => {
    render(<DiffView diff={DELETED} onOpen={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /^Open / })).toBeNull();
  });

  it("has no open button when nothing can open a file", () => {
    render(<DiffView diff={EDIT} />);
    expect(screen.queryByRole("button", { name: /^Open / })).toBeNull();
  });
});

describe("FileSection: header", () => {
  it("shows the folder dimmed, the file name, and the whole path as tooltip", () => {
    const { container } = render(<FileSection file={file({ path: "src/lib/store.ts" })} />);
    const path = container.querySelector(".diff-path")!;
    expect(path.getAttribute("title")).toBe("src/lib/store.ts");
    expect(path.querySelector(".muted")!.textContent).toBe("src/lib/");
    expect(path.textContent).toBe("src/lib/store.ts");
  });

  it("shows no folder for a file at the root", () => {
    const { container } = render(<FileSection file={file({ path: "README.md" })} />);
    expect(container.querySelector(".diff-path .muted")!.textContent).toBe("");
    expect(container.querySelector(".diff-path")!.textContent).toBe("README.md");
  });

  it("keeps a path with spaces and diacritics as it is", () => {
    const { container } = render(<FileSection file={file({ path: "tài liệu/ghi chú.md" })} />);
    expect(container.querySelector(".diff-path .muted")!.textContent).toBe("tài liệu/");
    expect(container.querySelector(".diff-path")!.textContent).toBe("tài liệu/ghi chú.md");
  });

  it("marks a new file and a deleted file, and nothing for an edit", () => {
    const badge = (status: FileDiff["status"]) => render(<FileSection file={file({ status })} />).container.querySelector(".badge")?.textContent;
    expect(badge("added")).toBe("new");
    expect(badge("deleted")).toBe("deleted");
    expect(badge("modified")).toBeUndefined();
  });

  it("shows the added and removed counts only when there are any", () => {
    const counts = (added: number, removed: number) => {
      const { container } = render(<FileSection file={file({ added, removed })} />);
      return [container.querySelector(".plus")?.textContent, container.querySelector(".minus")?.textContent];
    };
    expect(counts(3, 12)).toEqual(["+3", "-12"]);
    expect(counts(3, 0)).toEqual(["+3", undefined]);
    expect(counts(0, 1)).toEqual([undefined, "-1"]);
    expect(counts(0, 0)).toEqual([undefined, undefined]);
  });
});

describe("FileSection: lines", () => {
  it("numbers context lines on both sides, removed lines on the old side and added lines on the new", () => {
    const { container } = render(<DiffView diff={EDIT} />);
    expect(rows(container)).toEqual([
      ["hunk", "", "", "export function titleOf(t: Thread) {"],
      ["ctx", "10", "10", "const a = 1;"],
      ["del", "11", "", "const b = 2;"],
      ["add", "", "11", "const b = 3;"],
      ["add", "", "12", "const c = 4;"],
      // An empty line keeps its height with a space.
      ["ctx", "12", "13", " "],
      ["ctx", "13", "14", "return a;"],
    ]);
  });

  it("shows an ellipsis for a hunk header that names no function", () => {
    const { container } = render(<FileSection file={file({ lines: [line("hunk", ""), line("hunk", "fn main() {")] })} />);
    expect(rows(container)).toEqual([
      ["hunk", "", "", "⋯"],
      ["hunk", "", "", "fn main() {"],
    ]);
  });

  it("shows line number 0 rather than leaving it out", () => {
    const { container } = render(<FileSection file={file({ lines: [line("ctx", "x", 0, 0)] })} />);
    expect(rows(container)).toEqual([["ctx", "0", "0", "x"]]);
  });

  it("shows code that looks like HTML as text", () => {
    const { container } = render(<FileSection file={file({ lines: [line("add", "<img src=x onerror=alert(1)>", null, 1)] })} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".diff-line .text")!.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("says so when a file has no text changes", () => {
    const { container } = render(<DiffView diff={BINARY} />);
    expect(container.querySelectorAll(".diff-line")).toHaveLength(0);
    expect(container.querySelector(".diff-body")!.textContent).toBe("No text changes (binary file or mode change).");
  });

  it("does not say so for a file that has lines", () => {
    render(<DiffView diff={EDIT} />);
    expect(screen.queryByText(/No text changes/)).toBeNull();
  });
});

describe("FileSection: folding", () => {
  const caret = (root: ParentNode) => root.querySelector(".diff-head .caret")!;

  it("starts open", () => {
    const { container } = render(<DiffView diff={EDIT} />);
    expect(container.querySelector(".diff-body")).not.toBeNull();
    expect(caret(container).classList.contains("open")).toBe(true);
  });

  it("folds on a click on the header and opens again on the next", () => {
    const { container } = render(<DiffView diff={EDIT} />);
    const head = container.querySelector(".diff-head")!;
    fireEvent.click(head);
    expect(container.querySelector(".diff-body")).toBeNull();
    expect(caret(container).classList.contains("open")).toBe(false);
    // The header stays, with the counts.
    expect(container.querySelector(".diff-head .plus")!.textContent).toBe("+2");
    fireEvent.click(head);
    expect(rows(container)).toHaveLength(7);
    expect(caret(container).classList.contains("open")).toBe(true);
  });

  it("folds one file without folding the others", () => {
    const { container } = render(<DiffView diff={[EDIT, CREATED].join("\n")} />);
    const [first, second] = Array.from(container.querySelectorAll(".diff-file"));
    fireEvent.click(first.querySelector(".diff-head")!);
    expect(first.querySelector(".diff-body")).toBeNull();
    expect(second.querySelector(".diff-body")).not.toBeNull();
  });

  it("opens the file without folding the section when the open button is clicked", () => {
    const onOpen = vi.fn();
    const { container } = render(<FileSection file={file({ lines: [line("ctx", "x", 1, 1)] })} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: "Open src/lib/store.ts" }));
    expect(onOpen.mock.calls).toEqual([["src/lib/store.ts"]]);
    expect(container.querySelector(".diff-body")).not.toBeNull();
  });

  it("still offers to open the file while folded", () => {
    const onOpen = vi.fn();
    const { container } = render(<FileSection file={file()} onOpen={onOpen} />);
    fireEvent.click(container.querySelector(".diff-head")!);
    fireEvent.click(screen.getByRole("button", { name: "Open src/lib/store.ts" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".diff-body")).toBeNull();
  });
});

describe("FileSection: a very long file", () => {
  const long = (count: number) => file({ added: count, lines: Array.from({ length: count }, (_, i) => line("add", `line ${i + 1}`, null, i + 1)) });

  it("shows every line of a file of exactly 400 lines, with nothing to expand", () => {
    const { container } = render(<FileSection file={long(400)} />);
    expect(container.querySelectorAll(".diff-line")).toHaveLength(400);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("shows the first 400 lines of a longer file and offers the rest", () => {
    const { container } = render(<FileSection file={long(401)} />);
    const shown = container.querySelectorAll(".diff-line");
    expect(shown).toHaveLength(400);
    expect(shown[399].querySelector(".text")!.textContent).toBe("line 400");
    expect(screen.getByRole("button", { name: "Show all 401 lines" })).not.toBeNull();
  });

  it("shows all lines after the click, and the offer goes away", () => {
    const { container } = render(<FileSection file={long(1000)} />);
    fireEvent.click(screen.getByRole("button", { name: "Show all 1000 lines" }));
    const shown = container.querySelectorAll(".diff-line");
    expect(shown).toHaveLength(1000);
    expect(shown[999].querySelector(".text")!.textContent).toBe("line 1000");
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("keeps all lines shown after the section was folded and opened again", () => {
    const { container } = render(<FileSection file={long(450)} />);
    fireEvent.click(screen.getByRole("button", { name: "Show all 450 lines" }));
    const head = container.querySelector(".diff-head")!;
    fireEvent.click(head);
    fireEvent.click(head);
    expect(container.querySelectorAll(".diff-line")).toHaveLength(450);
  });

  it("expanding does not fold the section", () => {
    const { container } = render(<FileSection file={long(401)} />);
    fireEvent.click(screen.getByRole("button", { name: "Show all 401 lines" }));
    expect(container.querySelector(".diff-body")).not.toBeNull();
  });
});
