// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));

// The shell is chosen when `lib/platform` is imported; here a test picks it.
const platform = vi.hoisted(() => ({ shell: ["/bin/zsh", "-l"], windows: false }));
vi.mock("../src/lib/platform", () => ({
  get isWindows() {
    return platform.windows;
  },
  get terminalShell() {
    return platform.shell;
  },
}));

// xterm draws on a canvas. The stand-ins keep what the component did to them.
const xterm = vi.hoisted(() => {
  class FakeFit {
    static made: FakeFit[] = [];
    term: FakeTerminal | null = null;
    /** One entry per fit: whether the terminal was in the page by then. */
    fits: boolean[] = [];
    constructor() {
      FakeFit.made.push(this);
    }
    fit() {
      this.fits.push(!!this.term?.mount);
    }
  }
  class FakeTerminal {
    static made: FakeTerminal[] = [];
    rows = 24;
    cols = 80;
    options: Record<string, unknown>;
    addons: unknown[] = [];
    mount: HTMLElement | null = null;
    written: Uint8Array[] = [];
    lines: string[] = [];
    focused = 0;
    disposed = false;
    /** What is selected in the terminal, and the handler that sees a key before the terminal does. */
    selected = "";
    keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
    private listeners = new Set<(data: string) => void>();
    constructor(options: Record<string, unknown>) {
      this.options = { ...options };
      FakeTerminal.made.push(this);
    }
    loadAddon(addon: unknown) {
      this.addons.push(addon);
      if (addon instanceof FakeFit) addon.term = this;
    }
    open(el: HTMLElement) {
      this.mount = el;
    }
    focus() {
      this.focused++;
    }
    write(data: Uint8Array) {
      this.written.push(data);
    }
    writeln(line: string) {
      this.lines.push(line);
    }
    onData(cb: (data: string) => void) {
      this.listeners.add(cb);
      return { dispose: () => this.listeners.delete(cb) };
    }
    attachCustomKeyEventHandler(handler: (e: KeyboardEvent) => boolean) {
      this.keyHandler = handler;
    }
    hasSelection() {
      return this.selected !== "";
    }
    getSelection() {
      return this.selected;
    }
    clearSelection() {
      this.selected = "";
    }
    dispose() {
      this.disposed = true;
    }
    /** The user types into the terminal. */
    type(data: string) {
      this.listeners.forEach((cb) => cb(data));
    }
    get listening() {
      return this.listeners.size;
    }
  }
  return { FakeTerminal, FakeFit };
});
vi.mock("@xterm/xterm", () => ({ Terminal: xterm.FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: xterm.FakeFit }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

import { act, flush, render } from "./dom";
import { Terminal } from "../src/components/Terminal";
import { textToB64 } from "../src/lib/fs";
import { rpc } from "../src/lib/rpc";
import { SURFACE, type ColorScheme } from "../src/lib/theme";
import type { ProcessExitedNotification } from "../src/protocol/v2/ProcessExitedNotification";
import type { ProcessOutputDeltaNotification } from "../src/protocol/v2/ProcessOutputDeltaNotification";

const request = vi.mocked(rpc.request);
const onNotification = vi.mocked(rpc.onNotification);

class FakeResizeObserver {
  static made: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  constructor(readonly changed: () => void) {
    FakeResizeObserver.made.push(this);
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Props = { cwd: string; scheme: ColorScheme; active: boolean; focusOnStart: boolean };
const PROPS: Props = { cwd: "/work/app", scheme: "dark", active: true, focusOnStart: true };

/** Notification handlers the component has registered and not yet removed. */
let handlers: Map<string, Set<(params: unknown, method: string) => void>>;
/** What each request answers; a test replaces an entry to make one fail or wait. */
let answers: Record<string, () => Promise<unknown>>;

function setup(over: Partial<Props> = {}) {
  const props = { ...PROPS, ...over };
  const view = render(<Terminal {...props} />);
  return { view, show: (next: Partial<Props>) => view.rerender(<Terminal {...props} {...next} />) };
}

/** Lets the spawn answer. */
const settle = () => act(flush);

const term = (i = 0) => xterm.FakeTerminal.made[i];
const fit = (i = 0) => xterm.FakeFit.made[i];
const observer = (i = 0) => FakeResizeObserver.made[i];
const calls = (method: string) => request.mock.calls.filter(([m]) => m === method).map(([, params]) => params as Record<string, unknown>);
const handle = (i = 0) => calls("process/spawn")[i].processHandle as string;
const send = (method: string, params: unknown) => handlers.get(method)?.forEach((cb) => cb(params, method));
const output = (processHandle: string, text: string): ProcessOutputDeltaNotification => ({ processHandle, stream: "stdout", deltaBase64: textToB64(text), capReached: false });
const exited = (processHandle: string, exitCode: number): ProcessExitedNotification => ({ processHandle, exitCode, stdout: "", stdoutCapReached: false, stderr: "", stderrCapReached: false });
const xtermTheme = (scheme: ColorScheme) => ({
  background: SURFACE[scheme].background,
  foreground: SURFACE[scheme].foreground,
  cursor: SURFACE[scheme].foreground,
  selectionBackground: SURFACE[scheme].selection,
});

beforeEach(() => {
  platform.shell = ["/bin/zsh", "-l"];
  platform.windows = false;
  xterm.FakeTerminal.made = [];
  xterm.FakeFit.made = [];
  FakeResizeObserver.made = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  handlers = new Map();
  answers = {};
  request.mockImplementation((method: string) => (answers[method] ? answers[method]() : Promise.resolve({})) as Promise<never>);
  onNotification.mockImplementation((method, cb) => {
    if (!handlers.has(method)) handlers.set(method, new Set());
    handlers.get(method)!.add(cb);
    return () => handlers.get(method)!.delete(cb);
  });
});

describe("Terminal: starting the shell", () => {
  it("opens one terminal in its mount and fits it to the pane", () => {
    setup();
    expect(xterm.FakeTerminal.made).toHaveLength(1);
    expect(term().mount).toBe(document.querySelector(".term-view > .term-mount"));
    expect(term().addons).toEqual([fit()]);
    // Fitting before the terminal is in the page would measure nothing.
    expect(fit().fits).toEqual([true]);
  });

  it("sets the terminal up with a blinking cursor, a small monospace font and the scheme's colours", () => {
    setup({ scheme: "light" });
    expect(term().options).toEqual({
      fontSize: 12,
      fontFamily: "ui-monospace, SF Mono, Menlo, monospace",
      theme: xtermTheme("light"),
      cursorBlink: true,
    });
  });

  it("spawns the platform's shell in the workspace as a PTY of the terminal's size", () => {
    setup();
    term().rows = 24;
    expect(calls("process/spawn")).toEqual([
      {
        command: ["/bin/zsh", "-l"],
        processHandle: handle(),
        cwd: "/work/app",
        tty: true,
        streamStdin: true,
        streamStdoutStderr: true,
        outputBytesCap: null,
        timeoutMs: null,
        env: { TERM: "xterm-256color" },
        size: { rows: 24, cols: 80 },
      },
    ]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("spawns PowerShell where the platform says so", () => {
    platform.shell = ["powershell.exe", "-NoLogo"];
    setup({ cwd: "C:\\Users\\Some User\\dự án" });
    expect(calls("process/spawn")[0]).toMatchObject({ command: ["powershell.exe", "-NoLogo"], cwd: "C:\\Users\\Some User\\dự án" });
  });

  it("names its process with a handle of its own", () => {
    setup();
    setup();
    expect(handle(0)).toMatch(/^ide-term-[a-z0-9]+$/);
    expect(handle(1)).toMatch(/^ide-term-[a-z0-9]+$/);
    expect(handle(0)).not.toBe(handle(1));
  });

  it("listens for the process's output and its end", () => {
    setup();
    expect(handlers.get("process/outputDelta")?.size).toBe(1);
    expect(handlers.get("process/exited")?.size).toBe(1);
  });

  it("starts nothing without a workspace folder", async () => {
    setup({ cwd: "" });
    await settle();
    expect(xterm.FakeTerminal.made).toHaveLength(0);
    expect(request).not.toHaveBeenCalled();
    expect(onNotification).not.toHaveBeenCalled();
    expect(FakeResizeObserver.made).toHaveLength(0);
    expect(document.querySelector(".term-mount")).not.toBeNull();
  });

  it("writes the reason in red when the shell cannot be spawned", async () => {
    answers["process/spawn"] = () => Promise.reject(new Error("No such file or directory: /bin/zsh"));
    setup();
    await settle();
    expect(term().lines).toEqual(["\x1b[31mprocess/spawn failed: Error: No such file or directory: /bin/zsh\x1b[0m"]);
  });
});

describe("Terminal: output", () => {
  it("writes the process's output to the terminal as the bytes it sent", async () => {
    setup();
    await settle();
    send("process/outputDelta", output(handle(), "xin chào 🚀\r\n$ "));
    expect(term().written).toHaveLength(1);
    expect(term().written[0]).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(term().written[0])).toBe("xin chào 🚀\r\n$ ");
  });

  it("passes on bytes that are not text, and half a character at the end of a chunk", () => {
    setup();
    // 0xE1 0xBA is the start of "ế"; the last byte comes with the next chunk.
    send("process/outputDelta", { ...output(handle(), ""), deltaBase64: btoa("\xff\x00\xe1\xba") });
    send("process/outputDelta", { ...output(handle(), ""), deltaBase64: btoa("\xbf") });
    expect(term().written.map((bytes) => Array.from(bytes))).toEqual([[0xff, 0x00, 0xe1, 0xba], [0xbf]]);
  });

  it("writes stderr like stdout", () => {
    setup();
    send("process/outputDelta", { ...output(handle(), "zsh: command not found: foo\r\n"), stream: "stderr" });
    expect(new TextDecoder().decode(term().written[0])).toBe("zsh: command not found: foo\r\n");
  });

  it("shows output that arrives before the spawn request has answered", () => {
    answers["process/spawn"] = () => new Promise(() => {});
    setup();
    send("process/outputDelta", output(handle(), "Last login\r\n"));
    expect(term().written).toHaveLength(1);
  });

  it("ignores the output of another process", () => {
    setup();
    setup();
    send("process/outputDelta", output(handle(1), "for the second shell"));
    send("process/outputDelta", output("ide-term-somebody-else", "noise"));
    expect(term(0).written).toHaveLength(0);
    expect(term(1).written).toHaveLength(1);
  });

  it("says when the shell has exited, with its exit code", async () => {
    setup();
    await settle();
    send("process/exited", exited(handle(), 130));
    expect(term().lines).toEqual(["\r\n[process exited with code 130]"]);
  });

  it("ignores the exit of another process", async () => {
    setup();
    await settle();
    send("process/exited", exited("ide-term-somebody-else", 1));
    expect(term().lines).toEqual([]);
    term().type("a");
    expect(calls("process/writeStdin")).toHaveLength(1);
  });
});

describe("Terminal: typing", () => {
  it("sends what is typed to the shell's stdin as base64 of its UTF-8 bytes", async () => {
    setup();
    await settle();
    term().type("ls -la\r");
    expect(calls("process/writeStdin")).toEqual([{ processHandle: handle(), deltaBase64: btoa("ls -la\r"), closeStdin: false }]);
  });

  it.each([
    ["Vietnamese text", "echo 'tiếng Việt'"],
    ["an emoji", "🚀"],
    ["Ctrl+C", "\x03"],
    ["an arrow key", "\x1b[A"],
    ["a pasted block with Windows line ends", "line one\r\nline two\r\n"],
  ])("sends %s unchanged", async (_name, typed) => {
    setup();
    await settle();
    term().type(typed);
    expect(calls("process/writeStdin")).toEqual([{ processHandle: handle(), deltaBase64: textToB64(typed), closeStdin: false }]);
  });

  it("sends each keystroke as a request of its own, in order", async () => {
    setup();
    await settle();
    for (const key of ["g", "i", "t", "\r"]) term().type(key);
    expect(calls("process/writeStdin").map((p) => atob(p.deltaBase64 as string))).toEqual(["g", "i", "t", "\r"]);
  });

  it("drops what is typed before the shell exists", () => {
    answers["process/spawn"] = () => new Promise(() => {});
    setup();
    term().type("too early");
    expect(calls("process/writeStdin")).toHaveLength(0);
  });

  it("drops what is typed after the shell has exited", async () => {
    setup();
    await settle();
    send("process/exited", exited(handle(), 0));
    term().type("anyone there?");
    expect(calls("process/writeStdin")).toHaveLength(0);
  });

  it("drops what is typed when the shell could not be spawned", async () => {
    answers["process/spawn"] = () => Promise.reject(new Error("denied"));
    setup();
    await settle();
    term().type("hello");
    expect(calls("process/writeStdin")).toHaveLength(0);
  });

  it("keeps working when the server refuses a keystroke", async () => {
    answers["process/writeStdin"] = () => Promise.reject(new Error("stdin closed"));
    setup();
    await settle();
    term().type("a");
    term().type("b");
    // An unhandled rejection would fail the run.
    await settle();
    expect(calls("process/writeStdin")).toHaveLength(2);
  });
});

describe("Terminal: Ctrl+C on Windows", () => {
  let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

  beforeEach(() => {
    platform.windows = true;
    writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });

  /** A key as xterm hands it over. `sent` is whether the terminal goes on to send it to the shell. */
  function key(init: KeyboardEventInit, type = "keydown") {
    const e = new KeyboardEvent(type, { cancelable: true, ...init });
    return { sent: term().keyHandler!(e), prevented: e.defaultPrevented };
  }

  it("copies what is selected and does not interrupt", async () => {
    setup();
    await settle();
    term().selected = "lỗi ở dòng 3";
    expect(key({ key: "c", ctrlKey: true })).toEqual({ sent: false, prevented: true });
    expect(writeText.mock.calls).toEqual([["lỗi ở dòng 3"]]);
  });

  it("interrupts when nothing is selected, as the next Ctrl+C after a copy does", async () => {
    setup();
    await settle();
    expect(key({ key: "c", ctrlKey: true })).toEqual({ sent: true, prevented: false });
    term().selected = "x";
    key({ key: "c", ctrlKey: true });
    expect(key({ key: "c", ctrlKey: true }).sent).toBe(true);
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it("leaves every other key to the shell, whatever is selected", async () => {
    setup();
    await settle();
    term().selected = "x";
    for (const init of [
      { key: "c" },
      { key: "d", ctrlKey: true },
      { key: "C", ctrlKey: true, shiftKey: true },
      { key: "c", ctrlKey: true, altKey: true },
    ]) {
      expect(key(init)).toEqual({ sent: true, prevented: false });
    }
    // The key coming up again is not a second press.
    expect(key({ key: "c", ctrlKey: true }, "keyup").sent).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
    expect(term().selected).toBe("x");
  });

  it("does not interrupt either when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    setup();
    await settle();
    term().selected = "x";
    expect(key({ key: "c", ctrlKey: true }).sent).toBe(false);
    await settle();
  });

  it("is only the shell's on macOS, which copies with another key", async () => {
    platform.windows = false;
    setup();
    await settle();
    expect(term().keyHandler).toBeNull();
  });
});

describe("Terminal: resizing", () => {
  it("watches the size of its mount", () => {
    setup();
    expect(FakeResizeObserver.made).toHaveLength(1);
    expect(observer().observed).toEqual([document.querySelector(".term-mount")]);
  });

  it("fits the terminal again and tells the shell its new size", async () => {
    setup();
    await settle();
    term().rows = 40;
    term().cols = 132;
    observer().changed();
    expect(fit().fits).toHaveLength(2);
    expect(calls("process/resizePty")).toEqual([{ processHandle: handle(), size: { rows: 40, cols: 132 } }]);
  });

  it("only fits the terminal while the shell is not there yet", () => {
    answers["process/spawn"] = () => new Promise(() => {});
    setup();
    observer().changed();
    expect(fit().fits).toHaveLength(2);
    expect(calls("process/resizePty")).toHaveLength(0);
  });

  it("only fits the terminal once the shell has exited", async () => {
    setup();
    await settle();
    send("process/exited", exited(handle(), 0));
    observer().changed();
    expect(fit().fits).toHaveLength(2);
    expect(calls("process/resizePty")).toHaveLength(0);
  });

  it("keeps working when the server refuses a resize", async () => {
    answers["process/resizePty"] = () => Promise.reject(new Error("no such process"));
    setup();
    await settle();
    observer().changed();
    await settle();
    expect(calls("process/resizePty")).toHaveLength(1);
  });
});

describe("Terminal: keyboard focus", () => {
  it("takes the keyboard at start when its tab is in front and was just opened", () => {
    setup({ active: true, focusOnStart: true });
    expect(term().focused).toBe(1);
  });

  it("leaves the keyboard alone at start for a tab restored at launch", () => {
    setup({ active: true, focusOnStart: false });
    expect(term().focused).toBe(0);
  });

  it("leaves the keyboard alone at start while another tab is in front", () => {
    setup({ active: false, focusOnStart: true });
    expect(term().focused).toBe(0);
  });

  it("takes the keyboard when its tab comes to the front", () => {
    const { show } = setup({ active: false, focusOnStart: false });
    show({ active: true });
    expect(term().focused).toBe(1);
  });

  it("does not take the keyboard again on a render that changes nothing", () => {
    const { show } = setup({ active: true, focusOnStart: true });
    show({});
    show({ focusOnStart: false });
    expect(term().focused).toBe(1);
  });

  it("gives the keyboard back each time the tab returns to the front", () => {
    const { show } = setup({ active: true, focusOnStart: true });
    show({ active: false });
    show({ active: true });
    expect(term().focused).toBe(2);
  });
});

describe("Terminal: colour scheme", () => {
  it.each(["dark", "light"] as const)("starts in the %s colours", (scheme) => {
    setup({ scheme });
    expect(term().options.theme).toEqual(xtermTheme(scheme));
  });

  it("follows a change of scheme without restarting the shell", async () => {
    const { show } = setup({ scheme: "dark" });
    await settle();
    show({ scheme: "light" });
    expect(term().options.theme).toEqual(xtermTheme("light"));
    expect(xterm.FakeTerminal.made).toHaveLength(1);
    expect(term().disposed).toBe(false);
    expect(calls("process/spawn")).toHaveLength(1);
    expect(calls("process/kill")).toHaveLength(0);
  });
});

describe("Terminal: closing", () => {
  it("kills the shell and lets go of everything when its tab closes", async () => {
    const { view } = setup();
    await settle();
    view.unmount();
    expect(calls("process/kill")).toEqual([{ processHandle: handle() }]);
    expect(term().disposed).toBe(true);
    expect(term().listening).toBe(0);
    expect(observer().disconnected).toBe(true);
    expect(handlers.get("process/outputDelta")?.size).toBe(0);
    expect(handlers.get("process/exited")?.size).toBe(0);
  });

  it("kills a shell whose spawn answers only after the tab has closed", async () => {
    // React StrictMode mounts, unmounts and mounts again: the first shell must not be left running.
    const spawn = deferred<unknown>();
    answers["process/spawn"] = () => spawn.promise;
    const { view } = setup();
    view.unmount();
    expect(calls("process/kill")).toHaveLength(0);
    spawn.resolve({});
    await settle();
    expect(calls("process/kill")).toEqual([{ processHandle: handle() }]);
  });

  it("does not kill a shell that has already exited", async () => {
    const { view } = setup();
    await settle();
    send("process/exited", exited(handle(), 0));
    view.unmount();
    expect(calls("process/kill")).toHaveLength(0);
    expect(term().disposed).toBe(true);
  });

  it("does not kill a shell that never started", async () => {
    answers["process/spawn"] = () => Promise.reject(new Error("denied"));
    const { view } = setup();
    await settle();
    view.unmount();
    await settle();
    expect(calls("process/kill")).toHaveLength(0);
    expect(term().disposed).toBe(true);
  });

  it("keeps quiet when the kill is refused", async () => {
    answers["process/kill"] = () => Promise.reject(new Error("no such process"));
    const { view } = setup();
    await settle();
    view.unmount();
    await settle();
    expect(calls("process/kill")).toHaveLength(1);
  });

  it("passes on nothing typed, and writes no late output, after closing", async () => {
    const { view } = setup();
    await settle();
    const closed = term();
    view.unmount();
    closed.type("late");
    send("process/outputDelta", output(handle(), "late output"));
    expect(calls("process/writeStdin")).toHaveLength(0);
    expect(closed.written).toHaveLength(0);
  });
});

describe("Terminal: another workspace", () => {
  it("ends the shell of the old folder and starts one in the new folder", async () => {
    const { show } = setup({ cwd: "/work/app" });
    await settle();
    show({ cwd: "/work/other project" });
    await settle();
    expect(xterm.FakeTerminal.made).toHaveLength(2);
    expect(term(0).disposed).toBe(true);
    expect(term(1).disposed).toBe(false);
    expect(calls("process/kill")).toEqual([{ processHandle: handle(0) }]);
    expect(calls("process/spawn").map((p) => p.cwd)).toEqual(["/work/app", "/work/other project"]);
    expect(handle(1)).not.toBe(handle(0));
    // The new terminal sits in the same mount.
    expect(term(1).mount).toBe(document.querySelector(".term-mount"));
  });

  it("sends typing to the new shell only", async () => {
    const { show } = setup({ cwd: "/work/app" });
    await settle();
    show({ cwd: "/work/other" });
    await settle();
    term(0).type("old");
    term(1).type("new");
    expect(calls("process/writeStdin")).toEqual([{ processHandle: handle(1), deltaBase64: btoa("new"), closeStdin: false }]);
  });

  it("does not restart the shell for a render with the same folder", async () => {
    const { show } = setup();
    await settle();
    show({ active: false });
    show({ focusOnStart: false });
    expect(xterm.FakeTerminal.made).toHaveLength(1);
    expect(calls("process/spawn")).toHaveLength(1);
  });
});
