import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

import { fileLink } from "../src/lib/links";

describe("fileLink", () => {
  it.each([
    ["src/App.tsx", "src/App.tsx", null],
    ["./src/App.tsx", "src/App.tsx", null],
    ["src\\lib\\store.ts", "src/lib/store.ts", null],
    ["src/lib/../App.tsx", "src/App.tsx", null],
    ["/work/app/src/App.tsx", "/work/app/src/App.tsx", null],
    ["C:\\work\\app\\src\\main.rs", "C:\\work\\app\\src\\main.rs", null],
    ["C:/work/app/src/main.rs", "C:/work/app/src/main.rs", null],
    ["\\\\host\\share\\a.txt", "\\\\host\\share\\a.txt", null],
    ["Makefile", "Makefile", null],
  ])("takes %s for a file", (target, path, line) => {
    expect(fileLink(target)).toEqual({ path, line });
  });

  it.each([
    ["src/a.ts:12", "src/a.ts", 12],
    ["src/a.ts:12:5", "src/a.ts", 12],
    ["src/a.ts:12-20", "src/a.ts", 12],
    ["src/a.ts:12:5-14:2", "src/a.ts", 12],
    ["src/a.ts#L12", "src/a.ts", 12],
    ["src/a.ts#L12C3", "src/a.ts", 12],
    ["src/a.ts#L12-L20", "src/a.ts", 12],
    ["C:\\work\\app\\a.ts:7", "C:\\work\\app\\a.ts", 7],
    ["/work/dự án/ghi chú.md:3", "/work/dự án/ghi chú.md", 3],
    ["Makefile:3", "Makefile", 3],
  ])("reads the line of %s", (target, path, line) => {
    expect(fileLink(target)).toEqual({ path, line });
  });

  it("reads a path that is written as an address", () => {
    expect(fileLink("docs/ghi%20ch%C3%BA.md")).toEqual({ path: "docs/ghi chú.md", line: null });
    // A `%` that stands for itself.
    expect(fileLink("docs/100%.md")).toEqual({ path: "docs/100%.md", line: null });
  });

  it("leaves out a heading, which is no place the editor knows", () => {
    expect(fileLink("docs/guide.md#install")).toEqual({ path: "docs/guide.md", line: null });
    expect(fileLink("src/C#/a.cs")).toEqual({ path: "src/C#/a.cs", line: null });
  });

  it.each(["", "#install", "?q=1", "~/.hcodex/config.toml", "mailto:a@example.dev", "javascript:alert(1)", "file:///etc/hosts", "data:text/html,hi", "//example.dev/a", "../other/a.ts", "src/../../a.ts", ".", "src/.."])(
    "takes %j for no file of the workspace",
    (target) => {
      expect(fileLink(target)).toBeNull();
    },
  );
});
