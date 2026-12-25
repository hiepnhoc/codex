import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

import { embeddingRefused, headersRefuseEmbedding, isLocalUrl, normalizeUrl } from "../src/lib/browser";
import { rpc } from "../src/lib/rpc";

const request = vi.mocked(rpc.request);

describe("normalizeUrl", () => {
  it("reads a bare port as a local dev server", () => {
    expect(normalizeUrl("3000")).toBe("http://localhost:3000/");
    expect(normalizeUrl(" 5173 ")).toBe("http://localhost:5173/");
    expect(normalizeUrl("80")).toBe("http://localhost:80/");
    expect(normalizeUrl("65535")).toBe("http://localhost:65535/");
  });

  it("does not read one digit or six digits as a port", () => {
    expect(normalizeUrl("8")).toBeNull();
    expect(normalizeUrl("123456")).toBeNull();
  });

  it("gives a local host http, with its port and path kept", () => {
    expect(normalizeUrl("localhost")).toBe("http://localhost/");
    expect(normalizeUrl("localhost:5173/app?x=1#top")).toBe("http://localhost:5173/app?x=1#top");
    expect(normalizeUrl("127.0.0.1:8080")).toBe("http://127.0.0.1:8080/");
    expect(normalizeUrl("[::1]:3000")).toBe("http://[::1]:3000/");
    expect(normalizeUrl("app.localhost:1420/x")).toBe("http://app.localhost:1420/x");
    expect(normalizeUrl("LOCALHOST:3000")).toBe("http://localhost:3000/");
  });

  it("gives any other host name https", () => {
    expect(normalizeUrl("example.com")).toBe("https://example.com/");
    expect(normalizeUrl("docs.example.com/guide?page=2#install")).toBe("https://docs.example.com/guide?page=2#install");
    expect(normalizeUrl("example.com:8443/x")).toBe("https://example.com:8443/x");
  });

  it("keeps the scheme of a full http or https address", () => {
    expect(normalizeUrl("http://example.com")).toBe("http://example.com/");
    expect(normalizeUrl("HTTPS://Example.com/Path")).toBe("https://example.com/Path");
    expect(normalizeUrl("https://localhost:3000")).toBe("https://localhost:3000/");
  });

  it("refuses every scheme that is not http or https", () => {
    expect(normalizeUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeUrl("ftp://example.com/file")).toBeNull();
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeUrl("javascript:alert(document.domain)")).toBeNull();
    expect(normalizeUrl("data:text/html,<b>x</b>")).toBeNull();
  });

  it("refuses what is not an address: nothing, several words, a word without a dot", () => {
    expect(normalizeUrl("")).toBeNull();
    expect(normalizeUrl("   ")).toBeNull();
    expect(normalizeUrl("how to exit vim")).toBeNull();
    expect(normalizeUrl("example.com/a b")).toBeNull();
    expect(normalizeUrl("intranet")).toBeNull();
  });
});

describe("isLocalUrl", () => {
  it("is true for this machine, with or without a port", () => {
    expect(isLocalUrl("http://localhost/")).toBe(true);
    expect(isLocalUrl("http://localhost:3000/x")).toBe(true);
    expect(isLocalUrl("https://127.0.0.1:8443/")).toBe(true);
    expect(isLocalUrl("http://[::1]:8080/")).toBe(true);
    expect(isLocalUrl("http://app.localhost:1420/")).toBe(true);
  });

  it("is false for another host, even one that only looks local", () => {
    expect(isLocalUrl("https://example.com/")).toBe(false);
    expect(isLocalUrl("https://localhost.example.com/")).toBe(false);
    expect(isLocalUrl("http://notlocalhost/")).toBe(false);
    expect(isLocalUrl("http://127.0.0.2/")).toBe(false);
    expect(isLocalUrl("http://192.168.1.10:3000/")).toBe(false);
  });

  it("is false for text that is not an address", () => {
    expect(isLocalUrl("")).toBe(false);
    expect(isLocalUrl("localhost:3000")).toBe(false);
    expect(isLocalUrl("not a url")).toBe(false);
  });
});

/** What `curl -sI` prints: CRLF line ends, one block per response. */
const response = (...headers: string[]) => ["HTTP/1.1 200 OK", ...headers].join("\r\n") + "\r\n\r\n";

describe("headersRefuseEmbedding", () => {
  it("is false when there is no output or no framing header", () => {
    expect(headersRefuseEmbedding("")).toBe(false);
    expect(headersRefuseEmbedding(response("Content-Type: text/html", "Cache-Control: no-store"))).toBe(false);
  });

  it("is true for X-Frame-Options DENY or SAMEORIGIN, whatever the letter case", () => {
    expect(headersRefuseEmbedding(response("X-Frame-Options: DENY"))).toBe(true);
    expect(headersRefuseEmbedding(response("x-frame-options: sameorigin"))).toBe(true);
    expect(headersRefuseEmbedding(response("X-FRAME-OPTIONS:SameOrigin"))).toBe(true);
  });

  it("is false for an X-Frame-Options value browsers ignore", () => {
    expect(headersRefuseEmbedding(response("X-Frame-Options: ALLOWALL"))).toBe(false);
    expect(headersRefuseEmbedding(response("X-Frame-Options: ALLOW-FROM https://partner.example"))).toBe(false);
  });

  it("is true for a frame-ancestors policy that names who may embed", () => {
    expect(headersRefuseEmbedding(response("Content-Security-Policy: frame-ancestors 'none'"))).toBe(true);
    expect(headersRefuseEmbedding(response("Content-Security-Policy: default-src 'self'; frame-ancestors 'self' https://a.example; img-src *"))).toBe(true);
    expect(headersRefuseEmbedding(response("content-security-policy: frame-ancestors https://*.example.com"))).toBe(true);
  });

  it("is false for frame-ancestors * and for a policy without frame-ancestors", () => {
    expect(headersRefuseEmbedding(response("Content-Security-Policy: frame-ancestors *"))).toBe(false);
    expect(headersRefuseEmbedding(response("Content-Security-Policy: default-src 'self'; frame-ancestors * ; script-src 'none'"))).toBe(false);
    expect(headersRefuseEmbedding(response("Content-Security-Policy: default-src 'self'; img-src *"))).toBe(false);
  });

  it("is false for a report-only policy, which browsers do not enforce", () => {
    expect(headersRefuseEmbedding(response("Content-Security-Policy-Report-Only: frame-ancestors 'none'"))).toBe(false);
  });

  it("reads the last response of a redirect chain, not the redirects", () => {
    const redirect = "HTTP/1.1 301 Moved Permanently\r\nLocation: https://www.example.com/\r\nX-Frame-Options: DENY\r\n\r\n";
    expect(headersRefuseEmbedding(redirect + response("Content-Type: text/html"))).toBe(false);
    const open = "HTTP/1.1 302 Found\r\nLocation: /login\r\n\r\n";
    expect(headersRefuseEmbedding(open + response("X-Frame-Options: DENY"))).toBe(true);
  });

  it("reads output with bare LF line ends the same way", () => {
    expect(headersRefuseEmbedding("HTTP/2 200\nx-frame-options: DENY\n\n")).toBe(true);
  });
});

describe("embeddingRefused", () => {
  it("asks curl on the host for the headers of that address and reads them", async () => {
    request.mockResolvedValue({ exitCode: 0, stdout: response("X-Frame-Options: DENY"), stderr: "" });
    await expect(embeddingRefused("https://example.com/")).resolves.toBe(true);
    const [method, params] = request.mock.calls[0] as [string, { command: string[] }];
    expect(method).toBe("command/exec");
    expect(params.command[0]).toBe("curl");
    // After `--`, so an address can never be read as a curl option.
    expect(params.command.slice(-2)).toEqual(["--", "https://example.com/"]);
  });

  it("has curl throw the page away where the host can: /dev/null is no file to curl.exe", async () => {
    // Seen on Windows 11: with `-o /dev/null` curl.exe prints the status line, then stops with error 23.
    const send = async (host: { platform: string; userAgent: string }) => {
      vi.stubGlobal("navigator", host);
      vi.resetModules();
      const fresh = await import("../src/lib/browser");
      const { rpc: freshRpc } = await import("../src/lib/rpc");
      vi.mocked(freshRpc.request).mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
      await fresh.embeddingRefused("https://example.com/");
      // The latest request: the stand-in for the server may be the same one from host to host.
      const sent = vi.mocked(freshRpc.request).mock.calls;
      const [, params] = sent[sent.length - 1] as [string, { command: string[] }];
      return params.command[params.command.indexOf("-o") + 1];
    };
    expect(await send({ platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" })).toBe("NUL");
    expect(await send({ platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" })).toBe("/dev/null");
    vi.unstubAllGlobals();
  });

  it("counts a failed request as not refused", async () => {
    request.mockRejectedValue(new Error("app-server not connected"));
    await expect(embeddingRefused("https://example.com/")).resolves.toBe(false);
  });
});
