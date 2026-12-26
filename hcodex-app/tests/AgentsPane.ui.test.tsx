// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));
// The pane reads the store through hooks and acts through three functions. The tests hand it
// the threads and items directly and record what it asks for; the ordering (`agentRows`), the
// naming (`agentLabel`) and the rule for who takes direct input stay the store's own.
vi.mock("../src/lib/store", async () => ({
  ...(await vi.importActual<typeof import("../src/lib/store")>("../src/lib/store")),
  useAgentRows: vi.fn(),
  useItems: vi.fn(),
  useError: vi.fn(),
  usePlan: vi.fn(),
  useRetry: vi.fn(),
  messageAgent: vi.fn(),
  interrupt: vi.fn(),
  loadHistory: vi.fn(),
}));

import { useState } from "react";
import { act, fireEvent, flush, render, screen } from "./dom";
import { AgentsPane } from "../src/components/AgentsPane";
import { useAgentNotes } from "../src/lib/paneMemory";
import { agentRows, interrupt, loadHistory, messageAgent, useAgentRows, useError, useItems, usePlan, useRetry, type Plan, type ThreadMeta, type UiItem } from "../src/lib/store";
import type { ThreadItem } from "../src/protocol/v2/ThreadItem";

const NOW = Date.UTC(2026, 11, 25, 3, 0, 0);
const ROOT = "thread-root";

let threads: Record<string, ThreadMeta>;
let items: Record<string, UiItem[]>;
let errors: Record<string, string>;
let plans: Record<string, Plan>;

function meta(id: string, over: Partial<ThreadMeta> = {}): ThreadMeta {
  return {
    id,
    parentId: null,
    title: "",
    cwd: "/work/app",
    provider: "local-proxy",
    model: null,
    role: null,
    nickname: null,
    path: null,
    state: "idle",
    turnStartedAt: null,
    turnId: null,
    lastTurnMs: null,
    activity: "",
    directInput: null,
    known: true,
    historyLoaded: true,
    ...over,
  };
}

/** A sub-agent of the main thread that its parent owns, named by its path. */
function sub(name: string, over: Partial<ThreadMeta> = {}) {
  threads[name] = meta(name, { parentId: ROOT, path: `/root/${name}`, directInput: false, ...over });
}

const said = (id: string, text: string): UiItem => ({
  item: { type: "agentMessage", id, text, phase: null, memoryCitation: null } as unknown as ThreadItem,
  stream: "",
  done: true,
  startedAt: 0,
  completedAt: null,
});

const spies = { onSelect: vi.fn<(threadId: string) => void>(), onOpenFile: vi.fn<(path: string, line?: number) => void>() };

/** The pane as App holds it: a click on an agent makes it the one shown. */
function Host({ rootId, first }: { rootId: string | null; first: string | null }) {
  const [agentId, setAgentId] = useState(first);
  return (
    <AgentsPane
      rootId={rootId}
      agentId={agentId}
      onSelect={(id) => {
        spies.onSelect(id);
        setAgentId(id);
      }}
      onOpenFile={spies.onOpenFile}
    />
  );
}

function show(props: { rootId?: string | null; agentId?: string | null } = {}) {
  return render(<Host rootId={props.rootId === undefined ? ROOT : props.rootId} first={props.agentId ?? null} />);
}

const names = () => Array.from(document.querySelectorAll(".agents-list .agent-name")).map((n) => n.textContent);
const rowOf = (name: string) => screen.getAllByRole("option").find((r) => r.querySelector(".agent-name")!.textContent === name)!;
const selected = () => screen.getAllByRole("option").filter((r) => r.getAttribute("aria-selected") === "true").map((r) => r.querySelector(".agent-name")!.textContent);
const head = () => document.querySelector(".agent-view-head")!.textContent;
const box = () => document.querySelector<HTMLTextAreaElement>(".agent-composer textarea")!;
const sendButton = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
const hint = () => document.querySelector(".agent-hint")!.textContent;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const settle = () => act(flush);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval"] });
  threads = { [ROOT]: meta(ROOT) };
  items = {};
  errors = {};
  plans = {};
  vi.mocked(useAgentRows).mockImplementation((rootId) => agentRows(threads, rootId));
  vi.mocked(useItems).mockImplementation((id) => (id && items[id]) || []);
  vi.mocked(useError).mockImplementation((id) => (id && errors[id]) || "");
  vi.mocked(usePlan).mockImplementation((id) => (id && plans[id]) || null);
  vi.mocked(useRetry).mockReturnValue("");
  vi.mocked(messageAgent).mockResolvedValue("mail");
  vi.mocked(loadHistory).mockResolvedValue();
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("without sub-agents", () => {
  it.each([
    ["no session", null],
    ["a session without sub-agents", ROOT],
    ["a session the store does not know", "thread-gone"],
  ])("says there are none for %s", (_, rootId) => {
    show({ rootId });
    expect(document.body.textContent).toContain("No sub-agents in this session.");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.querySelector(".agent-composer")).toBeNull();
  });
});

describe("the list", () => {
  it("lists the sub-agents and leaves out the main thread, which is the conversation in the centre", () => {
    sub("b", { state: "done" });
    sub("a", { state: "running" });
    show();
    expect(names()).toEqual(["/root/a", "/root/b"]);
    expect(document.querySelector(".agents-title")!.textContent).toBe("Agents (2)1 running · 1 done");
  });

  it("indents an agent started by another agent under it", () => {
    sub("a", { state: "running" });
    threads.kid = meta("kid", { parentId: "a", path: "/root/a/kid" });
    show();
    expect(names()).toEqual(["/root/a", "/root/a/kid"]);
    expect(rowOf("/root/a").style.paddingLeft).toBe("8px");
    expect(rowOf("/root/a/kid").style.paddingLeft).toBe("22px");
  });

  it("says each agent's state, model and time, and what it is doing", () => {
    sub("a", { state: "running", model: "gpt-5-mini", turnStartedAt: NOW - 65_000, activity: "rg TODO src" });
    sub("b", { state: "notLoaded", lastTurnMs: 12_400 });
    show();
    expect(rowOf("/root/a").querySelector(".agent-detail")!.textContent).toBe("running · gpt-5-mini · 1m 05s");
    expect(rowOf("/root/a").querySelector(".agent-activity")!.textContent).toBe("rg TODO src");
    expect(rowOf("/root/b").querySelector(".agent-detail")!.textContent).toBe("done · 12s");
  });

  it("counts a running agent's time up every second", () => {
    sub("a", { state: "running", turnStartedAt: NOW - 5_000 });
    show();
    expect(rowOf("/root/a").querySelector(".agent-detail")!.textContent).toBe("running · 5s");
    act(() => void vi.advanceTimersByTime(2_000));
    expect(rowOf("/root/a").querySelector(".agent-detail")!.textContent).toBe("running · 7s");
  });
});

describe("the agent's transcript", () => {
  it("says why its last request is tried again, as the conversation does", () => {
    sub("a", { state: "running" });
    vi.mocked(useRetry).mockImplementation((id) => (id === "a" ? "Reconnecting... 1/5\nhết giờ chờ" : ""));
    show({ agentId: "a" });
    expect(document.querySelector(".working")).not.toBeNull();
    expect(document.querySelector(".retry")!.textContent).toBe("Reconnecting... 1/5\nhết giờ chờ");
  });

  it("opens a file it names at its line, unless there is no place to show one", () => {
    sub("a", { state: "done" });
    items.a = [said("m1", "Xem [a.ts](src/a.ts:7).")];
    const view = render(<AgentsPane rootId={ROOT} agentId="a" onSelect={() => {}} onOpenFile={spies.onOpenFile} />);
    fireEvent.click(document.querySelector(".msg.assistant a")!);
    expect(spies.onOpenFile.mock.calls).toEqual([["src/a.ts", 7]]);
    view.rerender(<AgentsPane rootId={ROOT} agentId="a" onSelect={() => {}} onOpenFile={spies.onOpenFile} links={false} />);
    expect(document.querySelector(".msg.assistant a")).toBeNull();
  });
});

describe("which agent is shown", () => {
  it("shows the agent the app picked", () => {
    sub("a", { state: "running" });
    sub("b", { state: "done" });
    show({ agentId: "b" });
    expect(selected()).toEqual(["/root/b"]);
    expect(head()).toContain("/root/b");
  });

  it("starts on an agent that is working when none was picked", () => {
    sub("a", { state: "done" });
    sub("b", { state: "running" });
    show();
    expect(selected()).toEqual(["/root/b"]);
  });

  it("stays on that agent when another one starts working", () => {
    sub("a", { state: "running" });
    const view = show();
    expect(selected()).toEqual(["/root/a"]);
    threads.a = { ...threads.a, state: "done" };
    sub("b", { state: "running" });
    view.rerender(<Host rootId={ROOT} first={null} />);
    expect(selected()).toEqual(["/root/a"]);
  });

  it("moves to the agent whose row is clicked, or chosen with the keyboard", () => {
    sub("a", { state: "running" });
    sub("b", { state: "done" });
    sub("c", { state: "done" });
    show();
    fireEvent.click(rowOf("/root/b"));
    expect(selected()).toEqual(["/root/b"]);
    fireEvent.keyDown(rowOf("/root/c"), { key: "Enter" });
    expect(selected()).toEqual(["/root/c"]);
    expect(spies.onSelect.mock.calls).toEqual([["b"], ["c"]]);
  });

  it("falls back to an agent that exists when the picked one is not in this session", () => {
    sub("a", { state: "done" });
    show({ agentId: "thread-of-another-session" });
    expect(selected()).toEqual(["/root/a"]);
  });
});

describe("the agent's transcript", () => {
  it("shows what the agent said", () => {
    sub("a", { state: "done" });
    items.a = [said("m1", "The diff looks right.")];
    show();
    expect(document.querySelector(".agent-view .items")!.textContent).toContain("The diff looks right.");
  });

  it("asks for the saved history of an agent that has not loaded it, once shown", () => {
    sub("a", { state: "done", historyLoaded: false });
    sub("b", { state: "done", historyLoaded: false });
    show({ agentId: "a" });
    expect(vi.mocked(loadHistory).mock.calls).toEqual([["a"]]);
    fireEvent.click(rowOf("/root/b"));
    expect(vi.mocked(loadHistory).mock.calls).toEqual([["a"], ["b"]]);
  });

  it("does not ask for a history that is loaded", () => {
    sub("a", { state: "done" });
    show();
    expect(loadHistory).not.toHaveBeenCalled();
  });

  it("says so when the agent has produced nothing", () => {
    sub("a", { state: "running" });
    show();
    expect(document.querySelector(".agent-view .items")!.textContent).toContain("Nothing from this agent yet.");
  });

  it("shows the agent's own failure", () => {
    sub("a", { state: "error" });
    errors.a = "stream disconnected";
    show();
    expect(document.querySelector(".agent-view .error")!.textContent).toBe("stream disconnected");
  });
});

describe("stopping an agent", () => {
  it("offers Stop while the agent runs, and stops that agent's turn", () => {
    sub("a", { state: "running" });
    show();
    fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
    expect(vi.mocked(interrupt).mock.calls).toEqual([["a"]]);
  });

  it("offers Stop while the agent waits for an approval: its turn is still open", () => {
    sub("a", { state: "waiting" });
    show();
    fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
    expect(vi.mocked(interrupt).mock.calls).toEqual([["a"]]);
  });

  it("offers no Stop for an agent that is not running", () => {
    sub("a", { state: "done" });
    show();
    expect(screen.queryByRole("button", { name: /Stop/ })).toBeNull();
  });
});

describe("messaging an agent", () => {
  it("sends what was typed to the agent shown, on Enter, and empties the box", async () => {
    sub("a", { state: "running" });
    sub("b", { state: "done" });
    show({ agentId: "a" });
    type("  Skip the vendored files  ");
    fireEvent.keyDown(box(), { key: "Enter" });
    await settle();
    expect(vi.mocked(messageAgent).mock.calls).toEqual([["a", "Skip the vendored files"]]);
    expect(box().value).toBe("");
  });

  it("sends on the button too, and nothing while the box is blank", async () => {
    sub("a", { state: "running" });
    show();
    expect(sendButton().disabled).toBe(true);
    type("   ");
    expect(sendButton().disabled).toBe(true);
    fireEvent.keyDown(box(), { key: "Enter" });
    type("go on");
    fireEvent.click(sendButton());
    await settle();
    expect(vi.mocked(messageAgent).mock.calls).toEqual([["a", "go on"]]);
  });

  it("adds a line on Shift+Enter instead of sending, and waits for an IME to finish", () => {
    sub("a", { state: "running" });
    show();
    type("first");
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(messageAgent).not.toHaveBeenCalled();
  });

  it("says before sending that an owned agent gets mail, and when a working one reads it", () => {
    sub("a", { state: "running" });
    show();
    expect(hint()).toBe("Its parent runs this agent, so this goes as mail: it reads it at its next step.");
  });

  it("says that an owned agent at rest reads its mail only when Main wakes it", () => {
    sub("a", { state: "done" });
    show();
    expect(hint()).toBe("Its parent runs this agent, so this goes as mail: it reads it when Main next wakes it.");
  });

  it("says nothing of mail for an agent that takes a turn of its own", () => {
    sub("a", { state: "idle", directInput: true });
    show();
    expect(hint()).toBe("");
  });

  it("keeps mail that was sent in view, with how it will be read, since the server does not echo it", async () => {
    sub("a", { state: "done" });
    show();
    type("Also run the tests");
    fireEvent.click(sendButton());
    await settle();
    const sent = document.querySelector(".agent-mail")!;
    expect(sent.querySelector(".agent-mail-text")!.textContent).toBe("Also run the tests");
    expect(sent.textContent).toContain("Sent as mail · it reads it when Main next wakes it");
  });

  it("adds no such note for a message that became a turn: the agent's transcript shows it", async () => {
    sub("a", { state: "idle", directInput: true });
    vi.mocked(messageAgent).mockResolvedValue("turn");
    show();
    type("Also run the tests");
    fireEvent.click(sendButton());
    await settle();
    expect(document.querySelector(".agent-mail")).toBeNull();
  });

  it("gives the text back and shows the server's reason when the message did not go", async () => {
    sub("a", { state: "done" });
    vi.mocked(messageAgent).mockRejectedValue(new Error("thread not found: a"));
    show();
    type("Also run the tests");
    fireEvent.click(sendButton());
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("thread not found: a");
    expect(box().value).toBe("Also run the tests");
    expect(document.querySelector(".agent-mail")).toBeNull();
  });

  it("keeps each agent's draft and sent mail while another agent is looked at", async () => {
    sub("a", { state: "running" });
    sub("b", { state: "done" });
    show({ agentId: "a" });
    type("for a");
    fireEvent.click(sendButton());
    await settle();
    type("half a thought");
    fireEvent.click(rowOf("/root/b"));
    expect(box().value).toBe("");
    expect(document.querySelector(".agent-mail")).toBeNull();
    fireEvent.click(rowOf("/root/a"));
    expect(box().value).toBe("half a thought");
    expect(document.querySelector(".agent-mail-text")!.textContent).toBe("for a");
  });

  it("keeps drafts and mail when the pane itself is left, where the one around it holds them", async () => {
    sub("a", { state: "done" });
    let shown = true;
    function Around() {
      const notes = useAgentNotes();
      return shown ? <AgentsPane rootId={ROOT} agentId="a" onSelect={() => {}} onOpenFile={() => {}} notes={notes} /> : null;
    }
    const view = render(<Around />);
    type("chạy cả test");
    fireEvent.click(sendButton());
    await settle();
    type("half a thought");
    shown = false;
    view.rerender(<Around />);
    expect(document.querySelector(".agent-composer")).toBeNull();
    shown = true;
    view.rerender(<Around />);
    expect(box().value).toBe("half a thought");
    expect(document.querySelector(".agent-mail-text")!.textContent).toBe("chạy cả test");
  });

  it.each(["closed", "notLoaded"] as const)("cannot message an agent that is %s, and says why", (state) => {
    sub("a", { state });
    show();
    expect(box().disabled).toBe(true);
    expect(hint()).toBe("This agent has finished and was unloaded, so nothing can reach it.");
    expect(sendButton().disabled).toBe(true);
  });
});
