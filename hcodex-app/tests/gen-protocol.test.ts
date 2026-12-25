import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { refreshProtocol } from "../scripts/gen-protocol-lib.mjs";

let dir: string;
let out: string;
let next: string;

const read = (file: string) => fs.readFileSync(path.join(out, file), "utf8");
/** Types as an earlier run left them. */
function earlier(stamp: string) {
  fs.mkdirSync(path.join(out, "v2"), { recursive: true });
  fs.writeFileSync(path.join(out, "v2", "Thread.ts"), "old");
  fs.writeFileSync(path.join(out, ".hcodex-stamp"), stamp);
}
/** What the binary does: writes the types into the folder it is given. */
const writes = (text: string) =>
  vi.fn((into: string) => {
    fs.mkdirSync(path.join(into, "v2"), { recursive: true });
    fs.writeFileSync(path.join(into, "v2", "Thread.ts"), text);
  });
const fails = () =>
  vi.fn((into: string) => {
    // A binary that dies half way leaves part of its output behind.
    fs.mkdirSync(path.join(into, "v2"), { recursive: true });
    fs.writeFileSync(path.join(into, "v2", "Half.ts"), "half");
    throw new Error("spawn hcodex ENOENT");
  });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hcodex-gen-protocol-"));
  out = path.join(dir, "src", "protocol");
  next = path.join(dir, "node_modules", ".next");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true });
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("refreshProtocol", () => {
  it("generates the types on a checkout that has none, and notes which binary they are from", () => {
    const generate = writes("new");
    expect(refreshProtocol({ out, next, stamp: "bin|1|2", force: false, generate })).toBe("generated");
    expect(read("v2/Thread.ts")).toBe("new");
    expect(read(".hcodex-stamp")).toBe("bin|1|2");
    expect(generate).toHaveBeenCalledExactlyOnceWith(next);
    expect(fs.existsSync(next)).toBe(false);
  });

  it("does nothing when the types are already from this binary", () => {
    earlier("bin|1|2");
    const generate = writes("new");
    expect(refreshProtocol({ out, next, stamp: "bin|1|2", force: false, generate })).toBe("fresh");
    expect(generate).not.toHaveBeenCalled();
    expect(read("v2/Thread.ts")).toBe("old");
  });

  it("replaces the types when the binary changed", () => {
    earlier("bin|1|2");
    fs.writeFileSync(path.join(out, "v2", "Gone.ts"), "a type the new binary no longer has");
    expect(refreshProtocol({ out, next, stamp: "bin|9|9", force: false, generate: writes("new") })).toBe("generated");
    expect(read("v2/Thread.ts")).toBe("new");
    expect(fs.existsSync(path.join(out, "v2", "Gone.ts"))).toBe(false);
    expect(read(".hcodex-stamp")).toBe("bin|9|9");
  });

  it("generates again when asked to, even from the same binary", () => {
    earlier("bin|1|2");
    expect(refreshProtocol({ out, next, stamp: "bin|1|2", force: true, generate: writes("new") })).toBe("generated");
    expect(read("v2/Thread.ts")).toBe("new");
  });

  it("generates every time for a binary it cannot identify, and leaves no note", () => {
    earlier("bin|1|2");
    expect(refreshProtocol({ out, next, stamp: "", force: false, generate: writes("new") })).toBe("generated");
    expect(read("v2/Thread.ts")).toBe("new");
    expect(fs.existsSync(path.join(out, ".hcodex-stamp"))).toBe(false);
  });

  it("generates when the note is there but the types are not", () => {
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, ".hcodex-stamp"), "bin|1|2");
    expect(refreshProtocol({ out, next, stamp: "bin|1|2", force: false, generate: writes("new") })).toBe("generated");
    expect(read("v2/Thread.ts")).toBe("new");
  });

  it("keeps the types of an earlier run when the binary cannot be run", () => {
    earlier("bin|1|2");
    expect(refreshProtocol({ out, next, stamp: "", force: false, generate: fails() })).toBe("kept");
    expect(read("v2/Thread.ts")).toBe("old");
    // Still the note of the binary they are from, so the next run with a binary tries again.
    expect(read(".hcodex-stamp")).toBe("bin|1|2");
    expect(fs.existsSync(path.join(out, "v2", "Half.ts"))).toBe(false);
    expect(fs.existsSync(next)).toBe(false);
  });

  it("gives the reason when the binary cannot be run and there are no types to go on with", () => {
    expect(() => refreshProtocol({ out, next, stamp: "", force: false, generate: fails() })).toThrow("spawn hcodex ENOENT");
    expect(fs.existsSync(out)).toBe(false);
    expect(fs.existsSync(next)).toBe(false);
  });

  it("does not take a run that wrote no types for a good one", () => {
    earlier("bin|1|2");
    const empty = vi.fn((into: string) => fs.mkdirSync(into, { recursive: true }));
    expect(refreshProtocol({ out, next, stamp: "bin|9|9", force: false, generate: empty })).toBe("kept");
    expect(read("v2/Thread.ts")).toBe("old");
    expect(() => {
      fs.rmSync(out, { recursive: true, force: true });
      refreshProtocol({ out, next, stamp: "bin|9|9", force: false, generate: empty });
    }).toThrow("it wrote no v2 types");
  });

  it("clears what an interrupted run left in the folder for new types", () => {
    fs.mkdirSync(path.join(next, "v2"), { recursive: true });
    fs.writeFileSync(path.join(next, "v2", "Stale.ts"), "from a run that was stopped");
    expect(refreshProtocol({ out, next, stamp: "bin|1|2", force: false, generate: writes("new") })).toBe("generated");
    expect(fs.existsSync(path.join(out, "v2", "Stale.ts"))).toBe(false);
  });
});
