import { describe, expect, it } from "vitest";
import { cells, parse } from "../src/components/Markdown";

const paragraph = (text: string) => ({ kind: "paragraph", text });
const heading = (level: number, text: string) => ({ kind: "heading", level, text });
const code = (lang: string, text: string) => ({ kind: "code", lang, text });
const item = (text: string, indent = 0, ordered = false) => ({ indent, ordered, text });

describe("cells", () => {
  it("splits a table row at its pipes and trims each cell", () => {
    expect(cells("| Name | Size |")).toEqual(["Name", "Size"]);
    expect(cells("  |a|b|c|  ")).toEqual(["a", "b", "c"]);
  });

  it("reads a row written without the outer pipes", () => {
    expect(cells("Name | Size")).toEqual(["Name", "Size"]);
  });

  it("keeps an empty cell in its place", () => {
    expect(cells("| a |  | c |")).toEqual(["a", "", "c"]);
  });
});

describe("parse: paragraphs", () => {
  it("returns no block for empty or blank text", () => {
    expect(parse("")).toEqual([]);
    expect(parse("\n  \n\t\n")).toEqual([]);
  });

  it("keeps the lines of one paragraph together and splits paragraphs at a blank line", () => {
    expect(parse("one\ntwo\n\nthree")).toEqual([paragraph("one\ntwo"), paragraph("three")]);
  });

  it("reads Windows and old Mac line ends like any other", () => {
    expect(parse("one\r\ntwo\r\n\r\nthree\rfour")).toEqual([paragraph("one\ntwo"), paragraph("three\nfour")]);
  });

  it("ends a paragraph where a heading, a list, a quote or a code block starts without a blank line", () => {
    expect(parse("text\n# Title").map((b) => b.kind)).toEqual(["paragraph", "heading"]);
    expect(parse("text\n- item").map((b) => b.kind)).toEqual(["paragraph", "list"]);
    expect(parse("text\n> said").map((b) => b.kind)).toEqual(["paragraph", "quote"]);
    expect(parse("text\n```\ncode\n```").map((b) => b.kind)).toEqual(["paragraph", "code"]);
  });
});

describe("parse: headings", () => {
  it("reads one to six # as the heading's level", () => {
    expect(parse("# One\n## Two\n###### Six")).toEqual([heading(1, "One"), heading(2, "Two"), heading(6, "Six")]);
  });

  it("takes seven #, or # without a space after it, for plain text", () => {
    expect(parse("####### Seven")).toEqual([paragraph("####### Seven")]);
    expect(parse("#hashtag")).toEqual([paragraph("#hashtag")]);
  });

  it("drops closing #s and the space around the title", () => {
    expect(parse("##   Title   ##")).toEqual([heading(2, "Title")]);
    expect(parse("# Title #")).toEqual([heading(1, "Title")]);
  });

  it("keeps a # that belongs to the title's last word", () => {
    expect(parse("## Using C#")).toEqual([heading(2, "Using C#")]);
    expect(parse("# F# and C# ##")).toEqual([heading(1, "F# and C#")]);
  });
});

describe("parse: code blocks", () => {
  it("reads a fenced block with its language, the content untouched", () => {
    expect(parse("```ts\nconst a = 1;\n\n  # not a heading\n- not a list\n```")).toEqual([code("ts", "const a = 1;\n\n  # not a heading\n- not a list")]);
  });

  it("reads a block without a language, and one fenced with tildes", () => {
    expect(parse("```\nplain\n```")).toEqual([code("", "plain")]);
    expect(parse("~~~sh\nls\n~~~")).toEqual([code("sh", "ls")]);
  });

  it("runs an unclosed block to the end, as while an answer is still streaming", () => {
    expect(parse("Run this:\n```sh\npnpm test\npnpm build")).toEqual([paragraph("Run this:"), code("sh", "pnpm test\npnpm build")]);
  });

  it("does not close a block on the other kind of fence, or on a shorter one", () => {
    expect(parse("```md\n~~~\ninner\n~~~\n```")).toEqual([code("md", "~~~\ninner\n~~~")]);
    expect(parse("````md\n```js\nx\n```\n````\nafter")).toEqual([code("md", "```js\nx\n```"), paragraph("after")]);
  });

  it("goes on with normal text after the closing fence", () => {
    expect(parse("```\na\n```\nafter")).toEqual([code("", "a"), paragraph("after")]);
  });

  it("keeps language names with signs in them", () => {
    expect(parse("```c++\nint x;\n```")).toEqual([code("c++", "int x;")]);
    expect(parse("```c#\nint x;\n```")).toEqual([code("c#", "int x;")]);
  });
});

describe("parse: rules and quotes", () => {
  it("reads three or more -, * or _ on a line as a rule, spaced or not", () => {
    for (const line of ["---", "***", "___", "- - -", "*****"]) {
      expect(parse(line), line).toEqual([{ kind: "rule" }]);
    }
  });

  it("does not read two dashes as a rule", () => {
    expect(parse("--")).toEqual([paragraph("--")]);
  });

  it("joins consecutive quoted lines into one quote without their markers", () => {
    expect(parse("> first\n>second\n>\n> third\n\nafter")).toEqual([{ kind: "quote", text: "first\nsecond\n\nthird" }, paragraph("after")]);
  });
});

describe("parse: lists", () => {
  it("reads -, * and + items as one unordered list", () => {
    expect(parse("- a\n* b\n+ c")).toEqual([{ kind: "list", items: [item("a"), item("b"), item("c")] }]);
  });

  it("reads numbered items, with a dot or a bracket, as ordered", () => {
    expect(parse("1. first\n2) second")).toEqual([{ kind: "list", items: [item("first", 0, true), item("second", 0, true)] }]);
  });

  it("records how far a nested item is indented, a tab counting as four spaces", () => {
    expect(parse("- a\n  - b\n\t- c\n    1. d")).toEqual([{ kind: "list", items: [item("a"), item("b", 2), item("c", 4), item("d", 4, true)] }]);
  });

  it("adds an indented line that is not an item to the item above it", () => {
    expect(parse("- first line\n  second line\n- next")).toEqual([{ kind: "list", items: [item("first line\nsecond line"), item("next")] }]);
  });

  it("ends the list at a line that is neither an item nor indented", () => {
    expect(parse("- a\nplain")).toEqual([{ kind: "list", items: [item("a")] }, paragraph("plain")]);
  });

  it("takes a number of up to three digits for a list item, a year for text", () => {
    expect(parse("999. item")[0].kind).toBe("list");
    expect(parse("2026. A year in review")).toEqual([paragraph("2026. A year in review")]);
  });

  it("does not take a dash without a space, or emphasis, for a list item", () => {
    expect(parse("-not a list")).toEqual([paragraph("-not a list")]);
    expect(parse("*emphasis* at the start")).toEqual([paragraph("*emphasis* at the start")]);
  });
});

describe("parse: tables", () => {
  it("reads a header, a separator and the rows below as a table", () => {
    expect(parse("| Name | Size |\n| --- | ---: |\n| a.ts | 1 kB |\n| b.ts | 2 kB |")).toEqual([
      {
        kind: "table",
        head: ["Name", "Size"],
        rows: [
          ["a.ts", "1 kB"],
          ["b.ts", "2 kB"],
        ],
      },
    ]);
  });

  it("reads a table written without the outer pipes", () => {
    expect(parse("Name | Size\n:-- | --:\na.ts | 1 kB")).toEqual([{ kind: "table", head: ["Name", "Size"], rows: [["a.ts", "1 kB"]] }]);
  });

  it("ends the table at the first line without a pipe", () => {
    expect(parse("| a | b |\n|---|---|\n| 1 | 2 |\nafter\n| not | a row |")).toEqual([
      { kind: "table", head: ["a", "b"], rows: [["1", "2"]] },
      paragraph("after\n| not | a row |"),
    ]);
  });

  it("reads a table with a header only", () => {
    expect(parse("| a | b |\n|---|---|")).toEqual([{ kind: "table", head: ["a", "b"], rows: [] }]);
  });

  it("takes a line with a pipe for text when no separator follows", () => {
    expect(parse("use a | b to pipe\nnext line")).toEqual([paragraph("use a | b to pipe\nnext line")]);
  });
});

describe("parse: a whole answer", () => {
  it("keeps the blocks of a typical answer in order", () => {
    const answer = ["## Plan", "", "Two steps:", "", "1. Install", "2. Run", "", "```sh", "pnpm test", "```", "", "> Note: offline.", "", "---", "Done."].join("\n");
    expect(parse(answer)).toEqual([
      heading(2, "Plan"),
      paragraph("Two steps:"),
      { kind: "list", items: [item("Install", 0, true), item("Run", 0, true)] },
      code("sh", "pnpm test"),
      { kind: "quote", text: "Note: offline." },
      { kind: "rule" },
      paragraph("Done."),
    ]);
  });
});
