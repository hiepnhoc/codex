// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/open", () => ({ openExternal: vi.fn() }));
// An icon is told apart by its name here, not by its path data.
vi.mock("../src/components/Icon", async () => {
  const { createElement } = await import("react");
  return { Icon: ({ name }: { name: string }) => createElement("i", { "data-icon": name }) };
});

import { act, fireEvent, render, screen } from "./dom";
import { Markdown } from "../src/components/Markdown";
import { openExternal } from "../src/lib/open";

const open = vi.mocked(openExternal);

/** The rendered `.md` container of a text. */
function md(text: string, onOpenFile?: (path: string, line?: number) => void): HTMLElement {
  const { container } = render(<Markdown text={text} onOpenFile={onOpenFile} />);
  return container.querySelector(".md") as HTMLElement;
}

/** Tag names of the container's direct children: the block structure at a glance. */
const tags = (el: Element) => Array.from(el.children).map((c) => c.tagName.toLowerCase());

const texts = (el: Element, selector: string) => Array.from(el.querySelectorAll(selector)).map((c) => c.textContent);

describe("blocks", () => {
  it("renders an empty container for empty or blank text", () => {
    expect(md("").children).toHaveLength(0);
    expect(md("\n  \n\t\n").children).toHaveLength(0);
  });

  it("renders each paragraph as a p, in order", () => {
    const el = md("first\n\nsecond");
    expect(tags(el)).toEqual(["p", "p"]);
    expect(texts(el, "p")).toEqual(["first", "second"]);
  });

  it("breaks the line where a paragraph has a line end", () => {
    const p = md("one\ntwo\nthree").querySelector("p")!;
    expect(p.querySelectorAll("br")).toHaveLength(2);
    expect(Array.from(p.childNodes).map((n) => n.nodeName.toLowerCase())).toEqual(["#text", "br", "#text", "br", "#text"]);
  });

  it("renders a heading one level below what was written, and never below h6", () => {
    const el = md("# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six");
    expect(tags(el)).toEqual(["h2", "h3", "h4", "h5", "h6", "h6"]);
    expect(el.querySelector("h2")!.textContent).toBe("One");
    expect(texts(el, "h6")).toEqual(["Five", "Six"]);
  });

  it("renders a rule as hr", () => {
    expect(tags(md("above\n\n---\n\nbelow"))).toEqual(["p", "hr", "p"]);
  });

  it("renders a quote as a blockquote whose content is Markdown again", () => {
    const quote = md("> **Note**\n>\n> - one\n> - two").querySelector("blockquote")!;
    expect(tags(quote)).toEqual(["p", "ul"]);
    expect(quote.querySelector("p strong")!.textContent).toBe("Note");
    expect(texts(quote, "li")).toEqual(["one", "two"]);
  });

  it("renders a bullet list as ul and a numbered list as ol", () => {
    const bullets = md("- a\n- b");
    expect(tags(bullets)).toEqual(["ul"]);
    expect(texts(bullets, "ul > li")).toEqual(["a", "b"]);
    const numbers = md("1. a\n2. b\n3) c");
    expect(tags(numbers)).toEqual(["ol"]);
    expect(texts(numbers, "ol > li")).toEqual(["a", "b", "c"]);
  });

  it("puts more indented items into a list inside the item above them", () => {
    const el = md("- fruit\n  - apple\n  - pear\n- bread");
    const top = el.querySelector(":scope > ul")!;
    expect(top.children).toHaveLength(2);
    expect(texts(top.children[0], ":scope > ul > li")).toEqual(["apple", "pear"]);
    expect(top.children[1].textContent).toBe("bread");
    expect(top.children[1].querySelector("ul")).toBeNull();
  });

  it("uses the kind of the first nested item for the inner list", () => {
    const el = md("- steps\n  1. first\n  2. second");
    expect(texts(el, "ul > li > ol > li")).toEqual(["first", "second"]);
  });

  it("nests three levels deep", () => {
    const el = md("- a\n  - b\n    - c");
    expect(el.querySelector("ul > li > ul > li > ul > li")!.textContent).toBe("c");
  });

  it("keeps an indented continuation line in its item, after a line break", () => {
    const li = md("- first line\n  second line").querySelector("li")!;
    expect(li.querySelectorAll("br")).toHaveLength(1);
    expect(li.textContent).toBe("first linesecond line");
  });

  it("renders a table with its head and body cells inside a scroll wrapper", () => {
    const el = md("| Name | Size |\n| --- | ---: |\n| a.ts | 12 |\n| b.ts | 7 |");
    expect(tags(el)).toEqual(["div"]);
    expect(el.firstElementChild!.classList.contains("md-table")).toBe(true);
    expect(texts(el, "thead th")).toEqual(["Name", "Size"]);
    expect(Array.from(el.querySelectorAll("tbody tr")).map((tr) => texts(tr, "td"))).toEqual([
      ["a.ts", "12"],
      ["b.ts", "7"],
    ]);
  });

  it("renders a table that has a head and no rows", () => {
    const el = md("| A | B |\n| --- | --- |");
    expect(texts(el, "thead th")).toEqual(["A", "B"]);
    expect(el.querySelectorAll("tbody tr")).toHaveLength(0);
  });
});

describe("code blocks", () => {
  it("shows the language and the code as written", () => {
    const el = md("```ts\nconst a = 1;\n  const b = **2**;\n```");
    const block = el.querySelector(".md-code")!;
    expect(block.querySelector(".md-code-head span")!.textContent).toBe("ts");
    expect(block.querySelector("pre code")!.textContent).toBe("const a = 1;\n  const b = **2**;");
    // Nothing inside a code block is formatted.
    expect(block.querySelector("strong")).toBeNull();
  });

  it("labels a block without a language as text", () => {
    expect(md("```\nplain\n```").querySelector(".md-code-head span")!.textContent).toBe("text");
  });

  it("shows a block whose fence is not closed yet, as while an answer streams", () => {
    const el = md("Here:\n\n```sh\npnpm test\npnpm bui");
    expect(tags(el)).toEqual(["p", "div"]);
    expect(el.querySelector("pre code")!.textContent).toBe("pnpm test\npnpm bui");
  });

  it("renders an empty block", () => {
    expect(md("```\n```").querySelector("pre code")!.textContent).toBe("");
  });

  it("gives each block its own copy button", () => {
    md("```\na\n```\n\ntext\n\n```\nb\n```");
    expect(screen.getAllByRole("button", { name: "Copy code" })).toHaveLength(2);
  });
});

describe("inline formatting", () => {
  it("renders a code span, and one in double backticks that holds a backtick", () => {
    const el = md("run `pnpm test` or `` a`b ``");
    expect(texts(el, "code")).toEqual(["pnpm test", "a`b"]);
    expect(el.textContent).toBe("run pnpm test or a`b");
  });

  it("does not format what is inside a code span", () => {
    const el = md("`**not bold** _x_ https://example.com`");
    expect(el.querySelector("code")!.textContent).toBe("**not bold** _x_ https://example.com");
    expect(el.querySelector("strong, em, a")).toBeNull();
  });

  it("renders bold written with stars or with underscores", () => {
    expect(texts(md("**one** and __two__"), "strong")).toEqual(["one", "two"]);
  });

  it("renders italic written with a star or with an underscore", () => {
    expect(texts(md("*one* and _two_"), "em")).toEqual(["one", "two"]);
  });

  it("renders struck text", () => {
    const el = md("~~old~~ new");
    expect(el.querySelector("del")!.textContent).toBe("old");
    expect(el.textContent).toBe("old new");
  });

  it("formats inside bold, italic and struck text", () => {
    const el = md("**bold with *italic* and `code`** ~~gone **twice**~~");
    expect(el.querySelector("strong > em")!.textContent).toBe("italic");
    expect(el.querySelector("strong > code")!.textContent).toBe("code");
    expect(el.querySelector("del > strong")!.textContent).toBe("twice");
  });

  it("leaves the underscores of a snake_case name alone", () => {
    const el = md("call read_file_text and max_output_tokens");
    expect(el.querySelector("em")).toBeNull();
    expect(el.textContent).toBe("call read_file_text and max_output_tokens");
  });

  it("leaves the underscores of a name written with accented letters alone", () => {
    // The letter before the first underscore and the one after the second are both accented:
    // with ASCII-only word characters each pair read as italic.
    for (const text of ["giá_trị_ô", "biến số_một_đếm và hàm_đếm_số", "tệ_tên_đầu_vào", "café_naïve_étude", "số_1_ở_2"]) {
      const el = md(text);
      expect(el.querySelector("em")).toBeNull();
      expect(el.textContent).toBe(text);
    }
  });

  it("still renders italic between underscores next to accented words", () => {
    expect(texts(md("đây là _nhấn mạnh_ đấy"), "em")).toEqual(["nhấn mạnh"]);
    expect(texts(md("_một_, _hai_."), "em")).toEqual(["một", "hai"]);
  });

  it("keeps a letter written as a base and a combining mark inside its word", () => {
    // "ố" as o + U+0302 + U+0301: the marks are not letters, and are still part of the word.
    const text = "so\u0302\u0301_một_o\u0302 và gia\u0301_trị_đây";
    const el = md(text);
    expect(el.querySelector("em")).toBeNull();
    expect(el.textContent).toBe(text);
  });

  it("leaves stars that stand alone, as in arithmetic", () => {
    const el = md("2 * 3 * 4 = 24");
    expect(el.querySelector("em")).toBeNull();
    expect(el.textContent).toBe("2 * 3 * 4 = 24");
  });

  it("keeps Vietnamese text with diacritics as written, formatted or not", () => {
    const el = md("**Xin chào** các bạn, đây là `mã nguồn` của *ứng dụng*.");
    expect(el.textContent).toBe("Xin chào các bạn, đây là mã nguồn của ứng dụng.");
    expect(el.querySelector("strong")!.textContent).toBe("Xin chào");
    expect(el.querySelector("code")!.textContent).toBe("mã nguồn");
    expect(el.querySelector("em")!.textContent).toBe("ứng dụng");
  });

  it("formats the text of headings, list items, quotes and table cells", () => {
    expect(md("## Using `rpc`").querySelector("h3 > code")!.textContent).toBe("rpc");
    expect(md("- a **b**").querySelector("li > strong")!.textContent).toBe("b");
    expect(md("> see *this*").querySelector("blockquote em")!.textContent).toBe("this");
    const table = md("| `k` | v |\n| --- | --- |\n| x | **y** |");
    expect(table.querySelector("th > code")!.textContent).toBe("k");
    expect(table.querySelector("td > strong")!.textContent).toBe("y");
  });
});

describe("links", () => {
  it("renders a link with its address as href and tooltip", () => {
    const a = md("read [the docs](https://example.com/docs) first").querySelector("a")!;
    expect(a.textContent).toBe("the docs");
    expect(a.getAttribute("href")).toBe("https://example.com/docs");
    expect(a.getAttribute("title")).toBe("https://example.com/docs");
  });

  it("formats the text of a link", () => {
    const a = md("[**bold** docs](https://example.com)").querySelector("a")!;
    expect(a.querySelector("strong")!.textContent).toBe("bold");
    expect(a.textContent).toBe("bold docs");
  });

  it("turns a bare address into a link, without the punctuation that ends the sentence", () => {
    const el = md("See https://example.com/a?b=1, then http://localhost:1420/.");
    expect(texts(el, "a")).toEqual(["https://example.com/a?b=1", "http://localhost:1420/"]);
    expect(el.textContent).toBe("See https://example.com/a?b=1, then http://localhost:1420/.");
  });

  it("keeps the bracket around a bare address out of the link", () => {
    const el = md("(https://example.com/x)");
    expect(el.querySelector("a")!.getAttribute("href")).toBe("https://example.com/x");
    expect(el.textContent).toBe("(https://example.com/x)");
  });

  it("opens a link in the system browser instead of navigating the app", () => {
    md("[docs](https://example.com/docs)");
    // `fireEvent` returns false when the handler prevented the default action.
    expect(fireEvent.click(screen.getByText("docs"))).toBe(false);
    expect(open.mock.calls).toEqual([["https://example.com/docs"]]);
  });

  it("opens a link in the system browser on a middle click too, and leaves the other buttons alone", () => {
    md("[docs](https://example.com/docs)");
    const click = (button: number) => fireEvent(screen.getByText("docs"), new MouseEvent("auxclick", { bubbles: true, cancelable: true, button }));
    // Left to the webview, a middle click would load the page in a window of the app.
    expect(click(1)).toBe(false);
    expect(open.mock.calls).toEqual([["https://example.com/docs"]]);
    expect(click(2)).toBe(true);
    expect(open.mock.calls).toHaveLength(1);
  });

  it("opens a bare address the same way", () => {
    md("go to https://example.com/x now");
    expect(fireEvent.click(screen.getByText("https://example.com/x"))).toBe(false);
    expect(open.mock.calls).toEqual([["https://example.com/x"]]);
  });

  it.each(["file:///etc/hosts", "mailto:someone@example.com", "javascript:alert(1)", "#install", "../outside.md", "?a=1", "~/notes.md"])(
    "shows a link the app can do nothing with as its text only: %s",
    (url) => {
      const openFile = vi.fn();
      const el = md(`see [**this** one](${url}) first`, openFile);
      expect(el.querySelector("a, [role=link]")).toBeNull();
      expect(el.querySelector("strong")!.textContent).toBe("this");
      expect(el.textContent).toBe("see this one first");
      fireEvent.click(screen.getByText("this"));
      expect(open).not.toHaveBeenCalled();
      expect(openFile).not.toHaveBeenCalled();
    },
  );
});

describe("links to files", () => {
  const openFile = vi.fn<(path: string, line?: number) => void>();

  it.each([
    ["[a](src/lib/a.ts)", ["src/lib/a.ts", undefined], "src/lib/a.ts"],
    ["[a](src/lib/a.ts:12)", ["src/lib/a.ts", 12], "src/lib/a.ts:12"],
    ["[a](src/lib/a.ts#L12-L20)", ["src/lib/a.ts", 12], "src/lib/a.ts:12"],
    ["[a](C:\\work\\a.ts:3)", ["C:\\work\\a.ts", 3], "C:\\work\\a.ts:3"],
    ["[a](<C:/dự án/ghi chú.md:7>)", ["C:/dự án/ghi chú.md", 7], "C:/dự án/ghi chú.md:7"],
    ["[a](<docs/read me.md>)", ["docs/read me.md", undefined], "docs/read me.md"],
    ["[a](docs/read%20me.md)", ["docs/read me.md", undefined], "docs/read me.md"],
    ["[a](src/app/(auth)/page.tsx:5)", ["src/app/(auth)/page.tsx", 5], "src/app/(auth)/page.tsx:5"],
  ])("open in the app, at the line they name: %s", (text, call, title) => {
    const link = md(text, openFile).querySelector("a")!;
    expect(link.getAttribute("title")).toBe(title);
    fireEvent.click(link);
    expect(openFile.mock.calls).toEqual([call]);
    expect(open).not.toHaveBeenCalled();
  });

  it("have no address of their own, so that no click can load them as a page, and answer Enter", () => {
    const link = md("[a](a.ts:3)", openFile).querySelector("a")!;
    expect(link.hasAttribute("href")).toBe(false);
    expect(link.tabIndex).toBe(0);
    expect(link.getAttribute("role")).toBe("link");
    fireEvent.keyDown(link, { key: "a" });
    fireEvent.keyDown(link, { key: "Enter" });
    expect(openFile.mock.calls).toEqual([["a.ts", 3]]);
  });

  it("are links in lists, tables and quotes too", () => {
    const el = md("- [a](a.ts)\n\n> [b](b.ts)\n\n| x |\n| --- |\n| [c](c.ts) |", openFile);
    el.querySelectorAll("a").forEach((a) => fireEvent.click(a));
    expect(openFile.mock.calls.map(([path]) => path)).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("are plain text where nothing can show a file", () => {
    const el = md("see [a.ts](src/a.ts:3)");
    expect(el.querySelector("a")).toBeNull();
    expect(el.textContent).toBe("see a.ts");
  });

  it("keep a web address with a line number a web address", () => {
    const el = md("[a](https://example.com/a.ts:12) [b](<https://example.com/b c>)", openFile);
    el.querySelectorAll("a").forEach((a) => fireEvent.click(a));
    expect(open.mock.calls).toEqual([["https://example.com/a.ts:12"], ["https://example.com/b c"]]);
    expect(openFile).not.toHaveBeenCalled();
  });
});

describe("what the model writes cannot inject markup", () => {
  it("shows HTML in a paragraph as text", () => {
    const el = md('<img src=x onerror="alert(1)"> and <script>alert(2)</script>');
    expect(el.querySelector("img, script")).toBeNull();
    expect(el.textContent).toBe('<img src=x onerror="alert(1)"> and <script>alert(2)</script>');
  });

  it("shows HTML in a code block as text", () => {
    const el = md("```html\n<b onclick=\"x()\">hi</b>\n```");
    expect(el.querySelector("b")).toBeNull();
    expect(el.querySelector("pre code")!.textContent).toBe('<b onclick="x()">hi</b>');
  });

  it("shows HTML in a table cell and in a link text as text", () => {
    const el = md("| <i>a</i> |\n| --- |\n| [<u>b</u>](https://example.com) |");
    expect(el.querySelector("i, u")).toBeNull();
    expect(el.querySelector("th")!.textContent).toBe("<i>a</i>");
    expect(el.querySelector("td a")!.textContent).toBe("<u>b</u>");
  });
});

describe("copying a code block", () => {
  let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
  const icon = () => screen.getByRole("button", { name: "Copy code" }).querySelector("[data-icon]")!.getAttribute("data-icon");

  beforeEach(() => {
    writeText = vi.fn<(text: string) => Promise<void>>();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
    vi.useRealTimers();
  });

  it("copies the code, without the fence or the language", async () => {
    writeText.mockResolvedValue(undefined);
    md("```sh\npnpm install\npnpm test\n```");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    });
    expect(writeText.mock.calls).toEqual([["pnpm install\npnpm test"]]);
  });

  it("shows a check mark once copied, and the copy icon again after 1.2 seconds", async () => {
    vi.useFakeTimers();
    writeText.mockResolvedValue(undefined);
    md("```\ncode\n```");
    expect(icon()).toBe("copy");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    });
    expect(icon()).toBe("check");
    act(() => {
      vi.advanceTimersByTime(1199);
    });
    expect(icon()).toBe("check");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(icon()).toBe("copy");
  });

  it("keeps the copy icon when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    md("```\ncode\n```");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(icon()).toBe("copy");
  });

  it("does nothing where there is no clipboard", async () => {
    Reflect.deleteProperty(navigator, "clipboard");
    md("```\ncode\n```");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    });
    expect(icon()).toBe("copy");
  });
});

describe("a text that changes", () => {
  it("renders the new text when an answer grows", () => {
    const { container, rerender } = render(<Markdown text="Hel" />);
    expect(container.querySelector(".md")!.textContent).toBe("Hel");
    rerender(<Markdown text={"Hello\n\n- one"} />);
    expect(tags(container.querySelector(".md")!)).toEqual(["p", "ul"]);
    expect(container.querySelector("li")!.textContent).toBe("one");
  });

  it("closes a streamed code block into the paragraphs that follow it", () => {
    const { container, rerender } = render(<Markdown text={"```js\nlet a"} />);
    expect(tags(container.querySelector(".md")!)).toEqual(["div"]);
    rerender(<Markdown text={"```js\nlet a\n```\ndone"} />);
    expect(tags(container.querySelector(".md")!)).toEqual(["div", "p"]);
    expect(container.querySelector("pre code")!.textContent).toBe("let a");
    expect(container.querySelector("p")!.textContent).toBe("done");
  });
});
