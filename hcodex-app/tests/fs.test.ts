import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

import { b64ToBytes, b64ToText, basename, dirname, isAbsolute, join, languageFor, readDir, readFile, resolveIn, textToB64, writeFile } from "../src/lib/fs";
import { rpc } from "../src/lib/rpc";

const request = vi.mocked(rpc.request);

describe("textToB64 / b64ToText", () => {
  it("encodes ASCII text as standard base64", () => {
    expect(textToB64("hello")).toBe("aGVsbG8=");
    expect(b64ToText("aGVsbG8=")).toBe("hello");
  });

  it("encodes non-ASCII text as its UTF-8 bytes", () => {
    expect(textToB64("é")).toBe("w6k=");
    expect(b64ToText("w6k=")).toBe("é");
  });

  it("maps the empty string to the empty string both ways", () => {
    expect(textToB64("")).toBe("");
    expect(b64ToText("")).toBe("");
  });

  it("gives back Vietnamese text, CJK and emoji unchanged", () => {
    const text = "Tiếng Việt có dấu — 日本語 — 🚀👩‍💻\r\n\tend";
    expect(b64ToText(textToB64(text))).toBe(text);
  });

  it("gives back text larger than one 32 KB chunk unchanged, also at the chunk boundary", () => {
    for (const bytes of [0x8000 - 1, 0x8000, 0x8000 + 1, 3 * 0x8000 + 17]) {
      const text = "x".repeat(bytes);
      expect(b64ToText(textToB64(text)), `${bytes} bytes`).toBe(text);
    }
  });

  it("gives back large text whose multi-byte characters straddle the chunk boundary", () => {
    // "aế🚀b" is 1 + 3 + 4 + 1 = 9 bytes: no multiple of it lands on 0x8000.
    const text = "aế🚀b".repeat(20_000);
    const b64 = textToB64(text);
    expect(b64ToBytes(b64)).toHaveLength(180_000);
    expect(b64ToText(b64)).toBe(text);
  });

  it("decodes bytes that are not UTF-8 as replacement characters instead of throwing", () => {
    expect(b64ToText("/w==")).toBe("\uFFFD");
  });
});

describe("b64ToBytes", () => {
  it("returns the bytes as they are, including 0x00 and bytes above 0x7f", () => {
    expect(Array.from(b64ToBytes("AAH/gA=="))).toEqual([0, 1, 255, 128]);
  });

  it("returns no bytes for the empty string", () => {
    expect(b64ToBytes("")).toHaveLength(0);
  });
});

describe("join", () => {
  it("puts one slash between a folder and a name", () => {
    expect(join("/home/me/work", "a.ts")).toBe("/home/me/work/a.ts");
    expect(join("/home/me/work", "src/lib/a.ts")).toBe("/home/me/work/src/lib/a.ts");
  });

  it("adds no second slash after a folder that ends with one", () => {
    expect(join("/home/me/work/", "a.ts")).toBe("/home/me/work/a.ts");
    expect(join("/", "etc")).toBe("/etc");
  });

  it("joins below a Windows folder with a slash, which Windows accepts and git paths use", () => {
    expect(join("C:\\work\\app", "src/a.ts")).toBe("C:\\work\\app/src/a.ts");
    expect(join("C:\\Users\\me\\.hcodex", "proxies.json")).toBe("C:\\Users\\me\\.hcodex/proxies.json");
  });

  it("adds nothing after a Windows folder that ends with a backslash", () => {
    expect(join("C:\\", "work")).toBe("C:\\work");
    expect(join("C:\\work\\", "a.ts")).toBe("C:\\work\\a.ts");
  });

  it("gives the same path for a file listed by the tree and the same file named by a diff", () => {
    // The explorer walks folder by folder; the Changes list joins the root and a git path once.
    const walked = join(join(join("C:\\work\\app", "src"), "lib"), "a.ts");
    expect(walked).toBe(join("C:\\work\\app", "src/lib/a.ts"));
  });
});

describe("basename", () => {
  it("is the last part of a POSIX path", () => {
    expect(basename("/home/me/work/a.ts")).toBe("a.ts");
    expect(basename("src/lib/a.ts")).toBe("a.ts");
  });

  it("is the last part of a Windows path", () => {
    expect(basename("C:\\work\\app\\src\\main.rs")).toBe("main.rs");
    expect(basename("C:\\work\\app")).toBe("app");
  });

  it("is the last part of a path that mixes both separators, whichever comes last", () => {
    expect(basename("C:\\work\\app/src/a.ts")).toBe("a.ts");
    expect(basename("C:/work/app\\a.ts")).toBe("a.ts");
  });

  it("is the name itself when there is no folder", () => {
    expect(basename("a.ts")).toBe("a.ts");
    expect(basename("")).toBe("");
  });

  it("is empty after a trailing separator, so callers fall back to the whole path", () => {
    expect(basename("/home/me/work/")).toBe("");
    expect(basename("C:\\")).toBe("");
  });
});

describe("languageFor", () => {
  it("maps an extension to its editor language", () => {
    expect(languageFor("src/a.ts")).toBe("typescript");
    expect(languageFor("src/App.tsx")).toBe("typescript");
    expect(languageFor("scripts/gen.mjs")).toBe("javascript");
    expect(languageFor("Cargo.toml")).toBe("ini");
    expect(languageFor("run.sh")).toBe("shell");
    expect(languageFor("README.md")).toBe("markdown");
  });

  it("ignores the letter case of the extension", () => {
    expect(languageFor("NOTES.MD")).toBe("markdown");
    expect(languageFor("Main.RS")).toBe("rust");
  });

  it("uses only the last extension", () => {
    expect(languageFor("types.d.ts")).toBe("typescript");
    expect(languageFor("backup.ts.bak")).toBe("plaintext");
  });

  it("knows a Dockerfile by its name or its extension", () => {
    expect(languageFor("Dockerfile")).toBe("dockerfile");
    expect(languageFor("docker/Dockerfile")).toBe("dockerfile");
    expect(languageFor("api.dockerfile")).toBe("dockerfile");
  });

  it("reads the file name of a Windows path", () => {
    expect(languageFor("C:\\work\\app\\src\\main.rs")).toBe("rust");
    expect(languageFor("C:\\work\\app\\Dockerfile")).toBe("dockerfile");
  });

  it("does not take a dot in a folder name for an extension", () => {
    expect(languageFor("my.ts/README")).toBe("plaintext");
    expect(languageFor("C:\\my.ts\\README")).toBe("plaintext");
  });

  it("is plaintext for no extension, an unknown one, or a dotfile", () => {
    expect(languageFor("Makefile")).toBe("plaintext");
    expect(languageFor("photo.png")).toBe("plaintext");
    expect(languageFor(".gitignore")).toBe("plaintext");
    expect(languageFor("")).toBe("plaintext");
  });

  it("is plaintext for an extension that names a built-in object property", () => {
    expect(languageFor("a.constructor")).toBe("plaintext");
    expect(languageFor("a.__proto__")).toBe("plaintext");
  });
});

describe("readDir", () => {
  const entry = (fileName: string, isDirectory: boolean) => ({ fileName, isDirectory, isFile: !isDirectory });

  it("lists folders first, each group by name, without .git, node_modules and target", async () => {
    request.mockResolvedValue({
      entries: [entry("zeta.ts", false), entry("node_modules", true), entry("src", true), entry(".git", true), entry("alpha.ts", false), entry("docs", true), entry("target", true)],
    });
    const names = (await readDir("/work")).map((e) => e.fileName);
    expect(names).toEqual(["docs", "src", "alpha.ts", "zeta.ts"]);
    expect(request).toHaveBeenCalledWith("fs/readDirectory", { path: "/work" });
  });
});

describe("writeFile", () => {
  it("sends the text as base64 of its UTF-8 bytes", async () => {
    request.mockResolvedValue(null);
    await writeFile("C:\\work\\hello.txt", "xin chào");
    expect(request).toHaveBeenCalledWith("fs/writeFile", { path: "C:\\work\\hello.txt", dataBase64: "eGluIGNow6Bv" });
  });
});

describe("readFile", () => {
  it("decodes the base64 the server sends as UTF-8 text", async () => {
    request.mockResolvedValue({ dataBase64: "eGluIGNow6Bv" });
    await expect(readFile("/work/hello.txt")).resolves.toBe("xin chào");
    expect(request).toHaveBeenCalledWith("fs/readFile", { path: "/work/hello.txt" });
  });
});

describe("isAbsolute", () => {
  it.each(["/work/a.ts", "C:\\work\\a.ts", "c:/work/a.ts", "\\\\host\\share\\a.ts"])("says %s names its own root", (path) => {
    expect(isAbsolute(path)).toBe(true);
  });

  it.each(["src/a.ts", "a.ts", "./a.ts", "..\\a.ts", "C:a.ts", ""])("says %s does not", (path) => {
    expect(isAbsolute(path)).toBe(false);
  });
});

describe("resolveIn", () => {
  it("takes a relative path from the folder", () => {
    expect(resolveIn("/work/app", "src/a.ts")).toBe("/work/app/src/a.ts");
    expect(resolveIn("C:\\work\\app", "src/a.ts")).toBe("C:\\work\\app/src/a.ts");
  });

  it("returns a POSIX absolute path as it came", () => {
    expect(resolveIn("/work/app", "/work/app/src/a.ts")).toBe("/work/app/src/a.ts");
    expect(resolveIn("/work/app", "/etc/hosts")).toBe("/etc/hosts");
  });

  it("writes a Windows path below the folder the way the file tree does", () => {
    expect(resolveIn("C:\\work\\app", "C:\\work\\app\\src\\a.ts")).toBe("C:\\work\\app/src/a.ts");
    expect(resolveIn("C:\\work\\app", "C:/work/app/src/a.ts")).toBe("C:\\work\\app/src/a.ts");
    expect(resolveIn("C:/work/app/", "C:\\work\\app\\a.ts")).toBe("C:/work/app/a.ts");
  });

  it("compares a drive letter without case, and keeps the folder's own spelling", () => {
    expect(resolveIn("C:\\Work\\App", "c:\\work\\app\\src\\a.ts")).toBe("C:\\Work\\App/src/a.ts");
  });

  it("leaves a Windows path outside the folder alone, a sibling with the same start included", () => {
    expect(resolveIn("C:\\work\\app", "D:\\other\\a.ts")).toBe("D:\\other\\a.ts");
    expect(resolveIn("C:\\work\\app", "C:\\work\\app2\\a.ts")).toBe("C:\\work\\app2\\a.ts");
  });

  it("never glues a drive path onto the folder", () => {
    expect(resolveIn("C:\\work\\app", "C:\\work\\app\\a.ts")).not.toContain("app/C:");
  });
});

describe("dirname", () => {
  it("is the folder a path is in, whichever separator it uses", () => {
    expect(dirname("/work/app/a.ts")).toBe("/work/app");
    expect(dirname("C:\\work\\app\\a.ts")).toBe("C:\\work\\app");
    expect(dirname("C:\\work\\app/src/a.ts")).toBe("C:\\work\\app/src");
  });

  it("is empty for a name with no folder, and for a file in the root", () => {
    expect(dirname("a.ts")).toBe("");
    expect(dirname("/a.ts")).toBe("");
    expect(dirname("")).toBe("");
  });
});
