import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { onNotification: vi.fn() } }));

import { mayChangeFiles, onWorkDone } from "../src/lib/workDone";
import { rpc } from "../src/lib/rpc";
import type { ThreadItem } from "../src/protocol/v2/ThreadItem";

const item = (type: string, over: Record<string, unknown> = {}) => ({ type, id: "i1", ...over }) as unknown as ThreadItem;
const READ = { type: "read", command: "cat a.ts", name: "a.ts", path: "a.ts" };
const UNKNOWN = { type: "unknown", command: "npm run build" };

describe("mayChangeFiles", () => {
  it.each([
    ["a file change", item("fileChange", { changes: [] }), true],
    ["a command the server cannot tell anything about", item("commandExecution", { commandActions: [] }), true],
    ["a command from a server that does not say", item("commandExecution"), true],
    ["a command with an unknown part", item("commandExecution", { commandActions: [READ, UNKNOWN] }), true],
    ["a command that only reads", item("commandExecution", { commandActions: [READ] }), false],
    ["an answer", item("agentMessage", { text: "ok" }), false],
  ])("%s", (_, step, expected) => {
    expect(mayChangeFiles(step)).toBe(expected);
  });
});

describe("onWorkDone", () => {
  let handlers: Map<string, Set<(params: unknown) => void>>;
  const emit = (method: string, params: unknown) => handlers.get(method)?.forEach((cb) => cb(params));

  beforeEach(() => {
    handlers = new Map();
    vi.mocked(rpc.onNotification).mockImplementation((method, cb) => {
      if (!handlers.has(method)) handlers.set(method, new Set());
      handlers.get(method)!.add(cb as (params: unknown) => void);
      return () => void handlers.get(method)!.delete(cb as (params: unknown) => void);
    });
  });

  it("tells of each step that may have changed a file, in any session, and of the end of a turn", () => {
    const cb = vi.fn();
    onWorkDone(cb);
    emit("item/completed", { threadId: "t1", item: item("commandExecution", { commandActions: [READ] }) });
    expect(cb).not.toHaveBeenCalled();
    emit("item/completed", { threadId: "t1", item: item("fileChange") });
    emit("turn/completed", { threadId: "t2", turn: { id: "turn-1" } });
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it("stops", () => {
    const cb = vi.fn();
    onWorkDone(cb)();
    emit("item/completed", { threadId: "t1", item: item("fileChange") });
    emit("turn/completed", { threadId: "t1", turn: { id: "turn-1" } });
    expect(cb).not.toHaveBeenCalled();
  });
});
