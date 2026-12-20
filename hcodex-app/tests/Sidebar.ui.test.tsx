// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "./dom";

// `platform.windows` is read on every render, so one file covers both hosts.
const platform = vi.hoisted(() => ({ windows: false }));
vi.mock("../src/lib/platform", () => ({
  get isWindows() {
    return platform.windows;
  },
}));

// The session list has its own tests; here it only shows what the sidebar handed it.
const sessions = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock("../src/components/Sessions", () => ({
  Sessions: (props: Record<string, unknown>) => {
    sessions.props = props;
    return <div data-testid="sessions" />;
  },
}));

import { Sidebar } from "../src/components/Sidebar";

type Props = ComponentProps<typeof Sidebar>;

function setup(over: Partial<Props> = {}) {
  const props: Props = {
    kind: "code",
    onKind: vi.fn(),
    cwd: "/work/app",
    chatDir: "/home/me/.hcodex/chat",
    activeRootId: null,
    refreshKey: 0,
    page: null,
    onPage: vi.fn(),
    onOpen: vi.fn(),
    onNew: vi.fn(),
    onWorkspace: vi.fn(),
    footer: "pid 4242 · /usr/local/bin/hcodex",
    resizer: <div data-testid="resizer" />,
    ...over,
  };
  const view = render(<Sidebar {...props} />);
  return { props, view };
}

const navLabels = () => Array.from(document.querySelectorAll(".nav-row")).map((row) => row.textContent?.trim());
const navRow = (label: string) => {
  const row = Array.from(document.querySelectorAll<HTMLElement>(".nav-row")).find((r) => r.textContent?.trim() === label);
  if (!row) throw new Error(`no nav row "${label}"`);
  return row;
};

beforeEach(() => {
  platform.windows = false;
  sessions.props = null;
});

describe("Sidebar: brand", () => {
  it("shows the app's name", () => {
    setup();
    expect(document.querySelector(".brand")?.textContent?.trim()).toBe("hcodex");
  });
});

describe("Sidebar: Chat/Code switch", () => {
  it("offers Chat and Code, in that order", () => {
    setup();
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.trim())).toEqual(["Chat", "Code"]);
  });

  it("marks Code as the mode in a code session", () => {
    setup({ kind: "code" });
    const chat = screen.getByRole("tab", { name: "Chat" });
    const code = screen.getByRole("tab", { name: "Code" });
    expect(code.getAttribute("aria-selected")).toBe("true");
    expect(code.classList.contains("on")).toBe(true);
    expect(chat.getAttribute("aria-selected")).toBe("false");
    expect(chat.classList.contains("on")).toBe(false);
  });

  it("marks Chat as the mode in a chat session", () => {
    setup({ kind: "chat" });
    const chat = screen.getByRole("tab", { name: "Chat" });
    const code = screen.getByRole("tab", { name: "Code" });
    expect(chat.getAttribute("aria-selected")).toBe("true");
    expect(chat.classList.contains("on")).toBe(true);
    expect(code.getAttribute("aria-selected")).toBe("false");
    expect(code.classList.contains("on")).toBe(false);
  });

  it("asks for chat when Chat is clicked", () => {
    const { props } = setup({ kind: "code" });
    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    expect(props.onKind).toHaveBeenCalledTimes(1);
    expect(props.onKind).toHaveBeenCalledWith("chat");
  });

  it("asks for code when Code is clicked", () => {
    const { props } = setup({ kind: "chat" });
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    expect(props.onKind).toHaveBeenCalledTimes(1);
    expect(props.onKind).toHaveBeenCalledWith("code");
  });

  it("reports a click on the mode that is already on: the app closes an open page with it", () => {
    const { props } = setup({ kind: "code" });
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    expect(props.onKind).toHaveBeenCalledWith("code");
  });

  it("lives in a tab list", () => {
    setup();
    expect(within(screen.getByRole("tablist")).getAllByRole("tab")).toHaveLength(2);
  });
});

describe("Sidebar: New button", () => {
  it("says New session in a code session", () => {
    setup({ kind: "code" });
    expect(document.querySelector(".new-session")?.textContent?.trim()).toBe("New session");
  });

  it("says New chat in a chat session", () => {
    setup({ kind: "chat" });
    expect(document.querySelector(".new-session")?.textContent?.trim()).toBe("New chat");
  });

  it("asks for a new session on click, once per click", () => {
    const { props } = setup();
    const button = screen.getByRole("button", { name: "New session" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(props.onNew).toHaveBeenCalledTimes(2);
    expect(props.onPage).not.toHaveBeenCalled();
    expect(props.onKind).not.toHaveBeenCalled();
  });
});

describe("Sidebar: pages", () => {
  it("lists every page on macOS and Linux, Proxies last", () => {
    setup();
    expect(navLabels()).toEqual(["Plugins", "Skills", "MCP servers", "Providers", "Hibox", "Proxies"]);
  });

  it("leaves Proxies out on Windows, which has no launchd jobs to drive", () => {
    platform.windows = true;
    setup();
    expect(navLabels()).toEqual(["Plugins", "Skills", "MCP servers", "Providers", "Hibox"]);
    expect(screen.queryByText("Proxies")).toBeNull();
  });

  it("lists the same pages in a chat session", () => {
    setup({ kind: "chat" });
    expect(navLabels()).toEqual(["Plugins", "Skills", "MCP servers", "Providers", "Hibox", "Proxies"]);
  });

  it("selects no row when no page is open", () => {
    setup({ page: null });
    expect(document.querySelectorAll(".nav-row.selected")).toHaveLength(0);
  });

  it("selects the row of the open page, and only that one", () => {
    setup({ page: "mcp" });
    const selected = Array.from(document.querySelectorAll(".nav-row.selected"));
    expect(selected.map((r) => r.textContent?.trim())).toEqual(["MCP servers"]);
  });

  it.each([
    ["Plugins", "plugins"],
    ["Skills", "skills"],
    ["MCP servers", "mcp"],
    ["Providers", "providers"],
    ["Hibox", "hibox"],
    ["Proxies", "proxies"],
  ] as const)("opens the %s page when its row is clicked", (label, page) => {
    const { props } = setup({ page: null });
    fireEvent.click(navRow(label));
    expect(props.onPage).toHaveBeenCalledTimes(1);
    expect(props.onPage).toHaveBeenCalledWith(page);
  });

  it("closes the open page when its own row is clicked again", () => {
    const { props } = setup({ page: "skills" });
    fireEvent.click(navRow("Skills"));
    expect(props.onPage).toHaveBeenCalledTimes(1);
    expect(props.onPage).toHaveBeenCalledWith(null);
  });

  it("goes straight from one page to another", () => {
    const { props } = setup({ page: "skills" });
    fireEvent.click(navRow("Hibox"));
    expect(props.onPage).toHaveBeenCalledWith("hibox");
  });

  it("selects nothing when the open page is one this machine does not list", () => {
    platform.windows = true;
    setup({ page: "proxies" });
    expect(document.querySelectorAll(".nav-row.selected")).toHaveLength(0);
  });

  it("follows the page it is given", () => {
    const { props, view } = setup({ page: "plugins" });
    view.rerender(<Sidebar {...props} page="providers" />);
    expect(Array.from(document.querySelectorAll(".nav-row.selected")).map((r) => r.textContent?.trim())).toEqual(["Providers"]);
    view.rerender(<Sidebar {...props} page={null} />);
    expect(document.querySelectorAll(".nav-row.selected")).toHaveLength(0);
  });
});

describe("Sidebar: session list", () => {
  it("hands the session list the mode, the folders and the open session", () => {
    const { props } = setup({ kind: "chat", cwd: "/work/app", chatDir: "/home/me/.hcodex/chat", activeRootId: "thread-9", refreshKey: 3 });
    expect(sessions.props).toEqual({
      kind: "chat",
      cwd: "/work/app",
      chatDir: "/home/me/.hcodex/chat",
      activeRootId: "thread-9",
      refreshKey: 3,
      onOpen: props.onOpen,
      onWorkspace: props.onWorkspace,
    });
  });

  it("passes a new refresh key on, so the list is fetched again", () => {
    const { props, view } = setup({ refreshKey: 1 });
    view.rerender(<Sidebar {...props} refreshKey={2} />);
    expect(sessions.props?.refreshKey).toBe(2);
  });

  it("puts the list between the pages and the footer", () => {
    setup();
    const children = Array.from(document.querySelector("aside.sidebar")!.children);
    const index = (selector: string) => children.findIndex((c) => c.matches(selector));
    expect(index(".nav")).toBeLessThan(index("[data-testid=sessions]"));
    expect(index("[data-testid=sessions]")).toBeLessThan(index(".side-footer"));
  });
});

describe("Sidebar: footer", () => {
  it("shows the server's status line, and repeats it as a tooltip for when it is cut", () => {
    setup({ footer: "pid 4242 · /usr/local/bin/hcodex" });
    const footer = document.querySelector(".side-footer")!;
    expect(footer.textContent).toBe("pid 4242 · /usr/local/bin/hcodex");
    expect(footer.getAttribute("title")).toBe("pid 4242 · /usr/local/bin/hcodex");
    expect(footer.querySelector(".dot.status-ready")).not.toBeNull();
  });

  it("shows a long Windows path with Vietnamese text whole, leaving the cut to CSS", () => {
    const footer = `pid 18244 · C:\\Users\\Nguyễn Văn Hiệp\\Tài liệu\\${"thư-mục-rất-dài\\".repeat(12)}hcodex.exe`;
    setup({ footer });
    const el = document.querySelector(".side-footer")!;
    expect(el.querySelector(".ellipsis")?.textContent).toBe(footer);
    expect(el.getAttribute("title")).toBe(footer);
  });

  it("shows an error raised while opening a session", () => {
    setup({ footer: "open session failed: Error: thread not found" });
    expect(document.querySelector(".side-footer .ellipsis")?.textContent).toBe("open session failed: Error: thread not found");
  });

  it("keeps its place with an empty status line", () => {
    setup({ footer: "" });
    const footer = document.querySelector(".side-footer")!;
    expect(footer.textContent).toBe("");
    expect(footer.getAttribute("title")).toBe("");
  });
});

describe("Sidebar: resizer", () => {
  it("holds the drag handle it was given, after everything else", () => {
    setup();
    const aside = document.querySelector("aside.sidebar")!;
    expect(aside.lastElementChild).toBe(screen.getByTestId("resizer"));
  });
});
