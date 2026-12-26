import { describe, expect, it, vi } from "vitest";
import { forwardLogs, logText } from "../src/lib/log";

describe("a logged value as text", () => {
  it("keeps a string as it is", () => {
    expect(logText("mở file: lỗi")).toBe("mở file: lỗi");
  });

  it("writes an object as JSON", () => {
    expect(logText({ code: 5, path: "C:\\work" })).toBe('{"code":5,"path":"C:\\\\work"}');
  });

  it("gives an error's stack once when it already holds the message", () => {
    const e = new Error("no such file");
    e.stack = "Error: no such file\n    at open (app.js:1:2)";
    expect(logText(e)).toBe(e.stack);
  });

  it("puts the message before a stack of frames alone, as WebKit's is", () => {
    const e = new TypeError("undefined is not an object");
    e.stack = "open@tauri://localhost/app.js:1:2";
    expect(logText(e)).toBe("TypeError: undefined is not an object\nopen@tauri://localhost/app.js:1:2");
  });

  it("names an error that has no stack", () => {
    const e = new RangeError("too long");
    e.stack = undefined;
    expect(logText(e)).toBe("RangeError: too long");
  });

  it.each([
    [undefined, "undefined"],
    [null, "null"],
    [0, "0"],
    [false, "false"],
  ])("writes %s as a word", (value, text) => {
    expect(logText(value)).toBe(text);
  });

  it("does not throw for what JSON cannot write", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(logText(loop)).toBe("[object Object]");
    expect(logText(10n)).toBe("[object BigInt]");
    expect(logText(Object.assign(Object.create(null), { a: 1n }))).toBe("[object Object]");
  });
});

describe("forwarding the page's errors", () => {
  function page() {
    const heard = new Map<string, (e: unknown) => void>();
    const console = { error: vi.fn(), warn: vi.fn() };
    const written = { ...console };
    const send = vi.fn();
    forwardLogs({ addEventListener: (type: string, f: never) => void heard.set(type, f) } as never, console, send);
    return { console, written, send, fire: (type: string, e: unknown) => heard.get(type)!(e) };
  }

  it.each(["error", "warn"] as const)("sends what console.%s writes and still writes it", (level) => {
    const p = page();
    p.console[level]("open link:", { code: 5 });
    expect(p.written[level]).toHaveBeenCalledExactlyOnceWith("open link:", { code: 5 });
    expect(p.send).toHaveBeenCalledExactlyOnceWith(level, 'open link: {"code":5}');
  });

  it("lets console.error return when its argument refers to itself", () => {
    const p = page();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(() => p.console.error("render:", loop)).not.toThrow();
    expect(p.send).toHaveBeenCalledWith("error", "render: [object Object]");
  });

  it("sends an uncaught error once, with its stack", () => {
    const p = page();
    const error = new Error("boom");
    p.fire("error", { message: "Uncaught Error: boom", error });
    expect(p.send).toHaveBeenCalledExactlyOnceWith("error", error.stack);
  });

  it("sends the message of an error that carries no object", () => {
    const p = page();
    p.fire("error", { message: "Script error.", error: null });
    expect(p.send).toHaveBeenCalledExactlyOnceWith("error", "Script error.");
  });

  it("sends the reason of a promise nobody caught", () => {
    const p = page();
    p.fire("unhandledrejection", { reason: "server gone" });
    expect(p.send).toHaveBeenCalledExactlyOnceWith("unhandledrejection", "server gone");
  });
});
