import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

import { MAX_FILE_BYTES, b64ToBytes, b64ToText, basename, decodeFile, dirname, isAbsolute, join, languageFor, pathKey, readDir, readFile, readTextFile, rememberWorkspace, resolveIn, samePath, startFolder, textToB64, writeFile } from "../src/lib/fs";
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

const bytes = (...b: number[]) => new Uint8Array(b);
const utf8 = (text: string) => new TextEncoder().encode(text);

describe("decodeFile", () => {
  it.each(["", "xin chào\r\nthế giới\n", "日本語 🚀", "\ta\u0001b"])("takes plain UTF-8 as it is, to be saved again: %j", (text) => {
    expect(decodeFile(utf8(text))).toEqual({ text, bom: false, readOnly: null });
  });

  it("keeps the UTF-8 mark out of the text, and says that there was one", () => {
    expect(decodeFile(bytes(0xef, 0xbb, 0xbf, ...utf8("chào")))).toEqual({ text: "chào", bom: true, readOnly: null });
  });

  it.each([
    ["little-endian", bytes(0xff, 0xfe, 0x41, 0x00, 0xbf, 0x1e)],
    ["big-endian", bytes(0xfe, 0xff, 0x00, 0x41, 0x1e, 0xbf)],
  ])("shows UTF-16 with its mark (%s), and does not let it be saved", (_, file) => {
    expect(decodeFile(file)).toEqual({ text: "Aế", bom: false, readOnly: expect.stringContaining("UTF-16") });
  });

  it("does not let a file in another encoding be saved: what cannot be read would be lost", () => {
    // "chào" in Windows-1258.
    const file = decodeFile(bytes(0x63, 0x68, 0xe0, 0x6f));
    expect(file.readOnly).toContain("not UTF-8");
    expect(file.text).toBe("ch\uFFFDo");
  });

  it("does not let a file with zero bytes be saved, even where it is valid UTF-8", () => {
    expect(decodeFile(bytes(0x61, 0x00, 0x62)).readOnly).toContain("binary");
  });
});

describe("readTextFile", () => {
  /** A server with one file; `meta` is what it says about it. */
  const serve = (content: Uint8Array, meta: () => unknown = () => ({ isDirectory: false, sizeBytes: content.length })) => {
    let binary = "";
    content.forEach((b) => (binary += String.fromCharCode(b)));
    request.mockImplementation((async (method: string) => (method === "fs/getMetadata" ? meta() : { dataBase64: btoa(binary) })) as typeof rpc.request);
  };
  const methods = () => request.mock.calls.map(([m]) => m);

  it("reads a file, after asking how large it is", async () => {
    serve(utf8("xin chào"));
    expect(await readTextFile("C:\\work\\a.txt")).toEqual({ text: "xin chào", bom: false, readOnly: null });
    expect(request.mock.calls).toEqual([
      ["fs/getMetadata", { path: "C:\\work\\a.txt" }],
      ["fs/readFile", { path: "C:\\work\\a.txt" }],
    ]);
  });

  it("opens files of up to 5 MB", () => {
    expect(MAX_FILE_BYTES).toBe(5 * 1024 * 1024);
  });

  it("turns a larger file away by its size, without reading it", async () => {
    serve(utf8("x"), () => ({ isDirectory: false, sizeBytes: 7 * 1024 * 1024 }));
    await expect(readTextFile("/work/big.log")).rejects.toThrow("it is 7.0 MB large, and the app opens files of up to 5.0 MB");
    expect(methods()).toEqual(["fs/getMetadata"]);
  });

  it.each([
    ["does not say how large it is", () => ({ isDirectory: false })],
    ["says it does not know", () => ({ isDirectory: false, sizeBytes: null })],
    [
      "does not answer that question",
      () => {
        throw new Error("unknown method");
      },
    ],
  ])("turns it away once it is read when the server %s", async (_, meta) => {
    serve(utf8("0123456789"), meta);
    await expect(readTextFile("/work/a.log", 9)).rejects.toThrow("large, and the app opens files of up to");
    await expect(readTextFile("/work/a.log", 10)).resolves.toMatchObject({ text: "0123456789" });
  });

  it("says that a folder is one", async () => {
    serve(utf8(""), () => ({ isDirectory: true, sizeBytes: 0 }));
    await expect(readTextFile("/work/src")).rejects.toThrow("it is a folder");
  });

  it("lets the server's own reason reach the caller", async () => {
    request.mockRejectedValue(new Error("fs/readFile: file not found"));
    await expect(readTextFile("/work/gone.ts")).rejects.toThrow("file not found");
  });

  it("reads a file of any size when no limit is wanted, and asks nothing first", async () => {
    serve(utf8("x"), () => ({ isDirectory: false, sizeBytes: 9e9 }));
    await expect(readTextFile("/work/a.log", Infinity)).resolves.toMatchObject({ text: "x" });
    expect(methods()).toEqual(["fs/readFile"]);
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

describe("startFolder", () => {
  /** A stand-in for the browser's storage; `null` is a page that has none. */
  const storage = (items: Record<string, string> | null) =>
    vi.stubGlobal(
      "localStorage",
      items && {
        getItem: (k: string) => items[k] ?? null,
        setItem: (k: string, v: string) => {
          items[k] = v;
        },
      },
    );
  /** The folders that exist on the host. */
  const folders = (...paths: string[]) =>
    request.mockImplementation((async (method: string, params: { path: string }) => {
      if (method !== "fs/getMetadata") throw new Error(`unexpected request ${method}`);
      if (!paths.includes(params.path)) throw new Error("fs/getMetadata: No such file or directory");
      return { isDirectory: true, isFile: false, isSymlink: false, createdAtMs: 0, modifiedAtMs: 0 };
    }) as unknown as typeof rpc.request);

  afterEach(() => {
    vi.unstubAllGlobals();
    request.mockReset();
  });

  it("is where the app was started, when that names a folder, without asking anything", async () => {
    storage({ "hcodex.workspace": "/work/last" });
    await expect(startFolder("/work/app", "/home/me/.hcodex")).resolves.toBe("/work/app");
    expect(request).not.toHaveBeenCalled();
  });

  it("is the workspace of last time when the start names none", async () => {
    storage({ "hcodex.workspace": "/work/last" });
    folders("/work/last");
    await expect(startFolder("", "/home/me/.hcodex")).resolves.toBe("/work/last");
    expect(request).toHaveBeenCalledWith("fs/getMetadata", { path: "/work/last" });
  });

  it("is the folder the hcodex home is in when that workspace is gone", async () => {
    storage({ "hcodex.workspace": "/work/deleted" });
    folders();
    await expect(startFolder("", "/home/me/.hcodex")).resolves.toBe("/home/me");
  });

  it("does not open a file that now has the name of the old workspace", async () => {
    storage({ "hcodex.workspace": "/work/now-a-file" });
    request.mockResolvedValue({ isDirectory: false, isFile: true, isSymlink: false, createdAtMs: 0, modifiedAtMs: 0 });
    await expect(startFolder("", "/home/me/.hcodex")).resolves.toBe("/home/me");
  });

  it("is the home folder on a first start, and on Windows too", async () => {
    storage({});
    await expect(startFolder("", "/Users/me/.hcodex")).resolves.toBe("/Users/me");
    await expect(startFolder("", "C:\\Users\\Some User\\.hcodex")).resolves.toBe("C:\\Users\\Some User");
    expect(request).not.toHaveBeenCalled();
  });

  it("is the hcodex home itself when that has no folder above it", async () => {
    storage({});
    await expect(startFolder("", ".hcodex")).resolves.toBe(".hcodex");
  });

  it("goes on without storage", async () => {
    storage(null);
    await expect(startFolder("", "/home/me/.hcodex")).resolves.toBe("/home/me");
    expect(() => rememberWorkspace("/work/app")).not.toThrow();
  });

  it("opens next time what rememberWorkspace kept", async () => {
    const items: Record<string, string> = {};
    storage(items);
    rememberWorkspace("F:\\proj\\app");
    expect(items).toEqual({ "hcodex.workspace": "F:\\proj\\app" });
    folders("F:\\proj\\app");
    await expect(startFolder("", "C:\\Users\\Some User\\.hcodex")).resolves.toBe("F:\\proj\\app");
  });
});

describe("pathKey / samePath", () => {
  it.each([
    // What the app joins, what the server answers, what a person types.
    ["C:\\Users\\me\\.hcodex/chat", "C:\\Users\\me\\.hcodex\\chat"],
    ["C:\\work/src/a.ts", "C:\\work\\src\\a.ts"],
    ["c:/Work/App/", "C:\\work\\app"],
    ["F:\\PROJECT GIT\\codex\\", "F:/PROJECT GIT/codex"],
    ["\\\\Host\\Share\\Dự án", "//host/share/dự án/"],
    ["C:\\", "c:/"],
    ["C:", "C:\\"],
    ["C:\\work\\\\src", "C:/work/src"],
    ["/work/app/", "/work/app"],
    ["/work//app", "/work/app"],
    ["/", "/"],
  ])("takes %j and %j for the same place", (a, b) => {
    expect(samePath(a, b)).toBe(true);
    expect(samePath(b, a)).toBe(true);
  });

  it.each([
    ["/work/app", "/work/App"],
    ["/work/app", "/work/app2"],
    ["/work/app", "/work"],
    ["C:\\work", "D:\\work"],
    ["C:\\work\\a", "C:\\work\\b"],
    ["/work/app", "work/app"],
    ["", "/"],
  ])("tells %j from %j", (a, b) => {
    expect(samePath(a, b)).toBe(false);
  });

  it("keeps the case of a path that has no drive: such a file system tells the two apart", () => {
    expect(pathKey("/Users/Me/Dự Án")).toBe("/Users/Me/Dự Án");
  });

  it("keeps a root's own separator", () => {
    expect(pathKey("/")).toBe("/");
    expect(pathKey("C:\\")).toBe("c:/");
    expect(pathKey("\\\\host\\share")).toBe("//host/share");
  });

  it("is the same for a key as for the path it came from", () => {
    for (const p of ["C:\\Work\\a.ts", "/work/app/", "\\\\Host\\x\\"]) expect(pathKey(pathKey(p))).toBe(pathKey(p));
  });

  it("takes an empty path for itself only", () => {
    expect(pathKey("")).toBe("");
    expect(samePath("", "")).toBe(true);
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
