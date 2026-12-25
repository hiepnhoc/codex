import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn() } }));

import { diffStat, rowTime, toBlocks } from "../src/components/ChatPane";
import { compact } from "../src/lib/tokens";
import { commandStatus } from "../src/components/TasksPane";
import { detail } from "../src/components/AgentsPane";
import type { AgentRow, UiItem } from "../src/lib/store";
import type { ThreadItem } from "../src/protocol/v2/ThreadItem";

const ui = (id: string, type: string, over: Partial<UiItem> & { fields?: Record<string, unknown> } = {}): UiItem => {
  const { fields, ...rest } = over;
  return { item: { id, type, ...fields } as unknown as ThreadItem, stream: "", done: true, startedAt: 0, completedAt: null, ...rest };
};

describe("compact (token counts in the composer)", () => {
  it("shows a count below a thousand as it is", () => {
    expect(compact(0)).toBe("0");
    expect(compact(999)).toBe("999");
  });

  it("shows thousands with one decimal below ten thousand", () => {
    expect(compact(1000)).toBe("1.0k");
    expect(compact(1234)).toBe("1.2k");
    expect(compact(9949)).toBe("9.9k");
  });

  it("never shows 10.0k: what rounds up to ten thousand has no decimal", () => {
    expect(compact(9950)).toBe("10k");
    expect(compact(9999)).toBe("10k");
    expect(compact(10_000)).toBe("10k");
  });

  it("shows whole thousands from ten thousand on", () => {
    expect(compact(12_345)).toBe("12k");
    expect(compact(128_000)).toBe("128k");
    expect(compact(1_048_576)).toBe("1049k");
  });
});

describe("toBlocks", () => {
  /** `msg:<id>` or `act:<id>+<id>`: the shape of the transcript at a glance. */
  const shape = (items: UiItem[]) => toBlocks(items).map((b) => (b.kind === "msg" ? `msg:${b.ui.item.id}` : `act:${b.items.map((x) => x.item.id).join("+")}`));

  it("is empty for an empty thread", () => {
    expect(toBlocks([])).toEqual([]);
  });

  it("keeps each message of the user and of the agent on its own", () => {
    expect(shape([ui("u1", "userMessage"), ui("a1", "agentMessage"), ui("a2", "agentMessage")])).toEqual(["msg:u1", "msg:a1", "msg:a2"]);
  });

  it("gathers everything done between two messages into one activity block, in order", () => {
    const items = [ui("u1", "userMessage"), ui("r1", "reasoning"), ui("c1", "commandExecution"), ui("f1", "fileChange"), ui("a1", "agentMessage")];
    expect(shape(items)).toEqual(["msg:u1", "act:r1+c1+f1", "msg:a1"]);
  });

  it("starts a new activity block after every message", () => {
    const items = [ui("c1", "commandExecution"), ui("a1", "agentMessage"), ui("c2", "commandExecution"), ui("t1", "mcpToolCall"), ui("a2", "agentMessage"), ui("c3", "commandExecution")];
    expect(shape(items)).toEqual(["act:c1", "msg:a1", "act:c2+t1", "msg:a2", "act:c3"]);
  });

  it("hands on the very items it was given, not copies", () => {
    const command = ui("c1", "commandExecution");
    const [block] = toBlocks([command]);
    expect(block.kind === "act" && block.items[0]).toBe(command);
  });
});

describe("rowTime", () => {
  const NOW = 1_800_000_000_000;

  it("is how long a finished step took", () => {
    expect(rowTime(ui("c1", "commandExecution", { startedAt: NOW - 90_000, completedAt: NOW - 15_000 }), NOW)).toBe("1m 15s");
  });

  it("is how long a running step has run so far", () => {
    expect(rowTime(ui("c1", "commandExecution", { done: false, startedAt: NOW - 12_000 }), NOW)).toBe("12s");
  });

  it("is nothing for a step from history, whose start is unknown", () => {
    expect(rowTime(ui("c1", "commandExecution", { startedAt: 0, completedAt: null }), NOW)).toBeUndefined();
    expect(rowTime(ui("c1", "commandExecution", { startedAt: 0, completedAt: NOW }), NOW)).toBeUndefined();
  });

  it("is nothing for a finished step whose end is unknown, rather than a time that keeps growing", () => {
    expect(rowTime(ui("c1", "commandExecution", { done: true, startedAt: NOW - 5000, completedAt: null }), NOW)).toBeUndefined();
  });
});

describe("diffStat", () => {
  it("counts added and removed lines, not the file header", () => {
    expect(diffStat("--- a/x.ts\n+++ b/x.ts\n@@ -1,3 +1,4 @@\n keep\n-old\n+new\n+more\n")).toEqual({ added: 2, removed: 1 });
  });

  it("counts nothing in an empty diff or one with context only", () => {
    expect(diffStat("")).toEqual({ added: 0, removed: 0 });
    expect(diffStat("@@ -1,2 +1,2 @@\n a\n b\n")).toEqual({ added: 0, removed: 0 });
  });
});

describe("commandStatus (Tasks pane)", () => {
  const command = (status: string, exitCode: number | null = null, done = true) => ui("c1", "commandExecution", { fields: { status, exitCode }, done });

  it("is running while the command is in progress", () => {
    expect(commandStatus(command("inProgress", null, false))).toBe("running");
  });

  it("is over, and no failure, for a command a stopped turn left in progress", () => {
    expect(commandStatus(command("inProgress", null, true))).toBe("done");
  });

  it("is done for a completed command that exited with 0, or whose exit code is unknown", () => {
    expect(commandStatus(command("completed", 0))).toBe("done");
    expect(commandStatus(command("completed", null))).toBe("done");
  });

  it("is failed for a completed command that exited with anything else", () => {
    expect(commandStatus(command("completed", 1))).toBe("failed");
    expect(commandStatus(command("completed", -1))).toBe("failed");
  });

  it("is failed for a command that failed to start or was declined", () => {
    expect(commandStatus(command("failed"))).toBe("failed");
    expect(commandStatus(command("declined"))).toBe("failed");
  });

  it("is done for an item that is not a command", () => {
    expect(commandStatus(ui("t1", "mcpToolCall", { fields: { status: "inProgress" } }))).toBe("done");
  });
});

describe("detail (agent list)", () => {
  const NOW = 1_800_000_000_000;
  const row = (over: Partial<AgentRow>): AgentRow => ({
    id: "t1",
    parentId: null,
    title: "",
    cwd: "/work",
    provider: "hibox",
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
    depth: 0,
    ...over,
  });

  it("is the state alone when nothing else is known", () => {
    expect(detail(row({ state: "idle" }), NOW)).toBe("idle");
  });

  it("adds the model and the time the running turn has taken", () => {
    expect(detail(row({ state: "running", model: "gpt-5", turnStartedAt: NOW - 65_000 }), NOW)).toBe("running · gpt-5 · 1m 05s");
  });

  it("shows how long the last turn took once nothing runs", () => {
    expect(detail(row({ state: "done", model: "gpt-5", lastTurnMs: 12_400 }), NOW)).toBe("done · gpt-5 · 12s");
  });

  it("shows a last turn of no time at all as 0s instead of dropping it", () => {
    expect(detail(row({ state: "idle", lastTurnMs: 0 }), NOW)).toBe("idle · 0s");
  });

  it("shows the running turn rather than the one before it", () => {
    expect(detail(row({ state: "running", turnStartedAt: NOW - 3000, lastTurnMs: 600_000 }), NOW)).toBe("running · 3s");
  });

  it("says in words what each state means to the user", () => {
    expect(detail(row({ state: "waiting" }), NOW)).toBe("needs approval");
    expect(detail(row({ state: "notLoaded" }), NOW)).toBe("done");
    expect(detail(row({ state: "error" }), NOW)).toBe("error");
    expect(detail(row({ state: "closed" }), NOW)).toBe("closed");
  });
});
