// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onAnyNotification: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));
vi.mock("../src/lib/open", () => ({ openExternal: vi.fn() }));

import { act, fireEvent, flush, render, screen } from "./dom";
import { Browser } from "../src/components/Browser";
import { openExternal } from "../src/lib/open";
import { rpc } from "../src/lib/rpc";
import type { CommandExecResponse } from "../src/protocol/v2/CommandExecResponse";

const request = vi.mocked(rpc.request);
const open = vi.mocked(openExternal);

const exec = (stdout: string): CommandExecResponse => ({ exitCode: 0, stdout, stderr: "" });
const ALLOWED = "HTTP/2 200\r\ncontent-type: text/html\r\n\r\n";
const REFUSED = "HTTP/2 200\r\nx-frame-options: DENY\r\n\r\n";

/** A request whose answer the test gives later. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets the header check answer and the component take it in. */
const settle = () => act(flush);

const address = () => screen.getByLabelText("Address") as HTMLInputElement;
const frame = () => document.querySelector<HTMLIFrameElement>("iframe.browser-frame");
const progress = () => document.querySelector(".browser-progress");
const note = () => document.querySelector(".browser-note");
const reloadButton = () => screen.getByRole("button", { name: "Reload the page" }) as HTMLButtonElement;
// Two buttons carry this name once a page is refused; the first is the one in the bar.
const externalButton = () => screen.getAllByRole("button", { name: "Open in the system browser" })[0] as HTMLButtonElement;

function setup(url: string) {
  const onUrl = vi.fn();
  const view = render(<Browser url={url} onUrl={onUrl} />);
  return { onUrl, view, show: (next: string) => view.rerender(<Browser url={next} onUrl={onUrl} />) };
}

/** Type into the address bar and press Enter. */
function submit(text: string) {
  fireEvent.change(address(), { target: { value: text } });
  fireEvent.submit(address().closest("form")!);
}

beforeEach(() => {
  request.mockImplementation(async () => exec(ALLOWED));
});

describe("Browser: no address yet", () => {
  it("asks for an address and shows no frame", () => {
    setup("");
    expect(screen.getByText("Type an address above. A port number opens that port on this machine.")).not.toBeNull();
    expect(frame()).toBeNull();
    expect(progress()).toBeNull();
    expect(note()).toBeNull();
  });

  it("puts the cursor in the address bar", () => {
    setup("");
    expect(document.activeElement).toBe(address());
    expect(address().value).toBe("");
    expect(address().getAttribute("placeholder")).toBe("Address, or a port like 3000");
  });

  it("has nothing to reload or to open outside", () => {
    setup("");
    expect(reloadButton().disabled).toBe(true);
    expect(externalButton().disabled).toBe(true);
  });

  it("asks the server nothing", async () => {
    setup("");
    await settle();
    expect(request).not.toHaveBeenCalled();
  });
});

describe("Browser: a page of this machine", () => {
  it("shows the page in a frame named after its host", () => {
    setup("http://localhost:3000/");
    expect(frame()?.getAttribute("src")).toBe("http://localhost:3000/");
    expect(frame()?.getAttribute("title")).toBe("localhost:3000");
    expect(address().value).toBe("http://localhost:3000/");
  });

  it("keeps the page in a sandbox that cannot navigate the app, and sends no referrer", () => {
    setup("http://localhost:3000/");
    const sandbox = frame()!.getAttribute("sandbox")!.split(" ");
    expect(sandbox.sort()).toEqual(["allow-downloads", "allow-forms", "allow-modals", "allow-same-origin", "allow-scripts"]);
    expect(sandbox).not.toContain("allow-top-navigation");
    expect(sandbox).not.toContain("allow-popups");
    expect(frame()!.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("shows the progress bar until the frame has loaded", () => {
    setup("http://localhost:3000/");
    expect(progress()).not.toBeNull();
    fireEvent.load(frame()!);
    expect(progress()).toBeNull();
  });

  it("does not take the keyboard away from where it was", () => {
    setup("http://localhost:3000/");
    expect(document.activeElement).not.toBe(address());
  });

  it.each(["http://localhost:3000/", "http://127.0.0.1:8317/", "http://[::1]:5173/", "http://app.localhost:1420/x"])("does not read the headers of %s", async (url) => {
    setup(url);
    await settle();
    expect(request).not.toHaveBeenCalled();
    expect(frame()).not.toBeNull();
  });

  it("enables Reload and the system browser button", () => {
    setup("http://localhost:3000/");
    expect(reloadButton().disabled).toBe(false);
    expect(externalButton().disabled).toBe(false);
  });
});

describe("Browser: a site that may refuse to be framed", () => {
  it("reads the site's headers with curl on the host, outside the sandbox", async () => {
    setup("https://example.com/docs?q=1");
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("command/exec", {
      command: ["curl", "-sIL", "-m", "6", "--proto", "=http,https", "--proto-redir", "=http,https", "-o", "/dev/null", "-D", "-", "--", "https://example.com/docs?q=1"],
      timeoutMs: 9000,
      outputBytesCap: 200_000,
      sandboxPolicy: { type: "dangerFullAccess" },
    });
  });

  it("keeps the frame when the site allows it", async () => {
    setup("https://example.com/");
    await settle();
    expect(frame()?.getAttribute("src")).toBe("https://example.com/");
    expect(frame()?.getAttribute("title")).toBe("example.com");
    expect(screen.queryByText(/does not allow being shown/)).toBeNull();
  });

  it("replaces the frame with an explanation when the site forbids framing", async () => {
    request.mockImplementation(async () => exec(REFUSED));
    setup("https://example.com/");
    expect(frame()).not.toBeNull();
    await settle();
    expect(frame()).toBeNull();
    expect(screen.getByText("example.com does not allow being shown inside another app.")).not.toBeNull();
    // Nothing is loading any more.
    expect(progress()).toBeNull();
  });

  it("names the port of a refusing site", async () => {
    request.mockImplementation(async () => exec("HTTP/1.1 200 OK\ncontent-security-policy: frame-ancestors 'none'\n\n"));
    setup("https://intranet.example.com:8443/wiki");
    await settle();
    expect(screen.getByText("intranet.example.com:8443 does not allow being shown inside another app.")).not.toBeNull();
  });

  it("opens a refused page in the system browser from the explanation", async () => {
    request.mockImplementation(async () => exec(REFUSED));
    setup("https://example.com/");
    await settle();
    const buttons = screen.getAllByRole("button", { name: "Open in the system browser" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("https://example.com/");
  });

  it("shows the page anyway when the headers cannot be read", async () => {
    request.mockImplementation(async () => {
      throw new Error("curl: not found");
    });
    setup("https://example.com/");
    await settle();
    expect(frame()).not.toBeNull();
    expect(screen.queryByText(/does not allow being shown/)).toBeNull();
  });

  it("forgets the refusal when the tab moves to another page", async () => {
    request.mockImplementation(async () => exec(REFUSED));
    const { show } = setup("https://example.com/");
    await settle();
    expect(frame()).toBeNull();
    show("http://localhost:3000/");
    expect(frame()?.getAttribute("src")).toBe("http://localhost:3000/");
    expect(screen.queryByText(/does not allow being shown/)).toBeNull();
  });

  it("ignores the answer about a page the tab has already left", async () => {
    const slow = deferred<CommandExecResponse>();
    request.mockImplementation(() => slow.promise);
    const { show } = setup("https://slow.example.com/");
    show("http://localhost:3000/");
    await act(async () => {
      slow.resolve(exec(REFUSED));
      await flush();
    });
    expect(frame()?.getAttribute("src")).toBe("http://localhost:3000/");
    expect(screen.queryByText(/does not allow being shown/)).toBeNull();
  });

  it("checks the headers of each address the tab is given", async () => {
    const { show } = setup("https://one.example.com/");
    await settle();
    show("https://two.example.com/");
    await settle();
    const urls = request.mock.calls.map(([, params]) => (params as { command: string[] }).command.slice(-1)[0]);
    expect(urls).toEqual(["https://one.example.com/", "https://two.example.com/"]);
  });
});

describe("Browser: address bar", () => {
  it.each([
    ["3000", "http://localhost:3000/"],
    ["localhost:5173/app", "http://localhost:5173/app"],
    ["127.0.0.1:8317", "http://127.0.0.1:8317/"],
    ["example.com", "https://example.com/"],
    ["  docs.example.com/guide?x=1#top  ", "https://docs.example.com/guide?x=1#top"],
    ["http://example.com/a%20b", "http://example.com/a%20b"],
    ["HTTPS://Example.COM/Path", "https://example.com/Path"],
  ])("goes to the full address of %j", (typed, url) => {
    const { onUrl } = setup("");
    submit(typed);
    expect(onUrl).toHaveBeenCalledTimes(1);
    expect(onUrl).toHaveBeenCalledWith(url);
    expect(note()).toBeNull();
    expect(address().getAttribute("aria-invalid")).toBe("false");
  });

  it("leaves the tab's address to the parent: the frame only changes when the new one comes back", () => {
    const { onUrl, show } = setup("http://localhost:3000/");
    submit("5173");
    expect(onUrl).toHaveBeenCalledWith("http://localhost:5173/");
    expect(frame()?.getAttribute("src")).toBe("http://localhost:3000/");
    show("http://localhost:5173/");
    expect(frame()?.getAttribute("src")).toBe("http://localhost:5173/");
    expect(address().value).toBe("http://localhost:5173/");
  });

  it.each(["hello world", "localhost :3000", "notahost", "7", "ftp://example.com/file", "javascript://example.com/%0Aalert(1)", "", "   "])(
    "refuses %j and says what an address looks like",
    (typed) => {
      const { onUrl } = setup("http://localhost:3000/");
      submit(typed);
      expect(onUrl).not.toHaveBeenCalled();
      expect(note()?.textContent).toBe("That is not an address. Try a port (3000), localhost:5173, or example.com.");
      expect(address().getAttribute("aria-invalid")).toBe("true");
      expect(address().classList.contains("invalid")).toBe(true);
      // The page that was open stays.
      expect(frame()?.getAttribute("src")).toBe("http://localhost:3000/");
    },
  );

  it("keeps what was typed when it is refused", () => {
    setup("");
    submit("hello world");
    expect(address().value).toBe("hello world");
  });

  it("drops the refusal as soon as the address is edited", () => {
    setup("");
    submit("hello world");
    fireEvent.change(address(), { target: { value: "hello" } });
    expect(note()).toBeNull();
    expect(address().getAttribute("aria-invalid")).toBe("false");
    expect(address().classList.contains("invalid")).toBe(false);
  });

  it("shows the progress bar again once a refused address is corrected", () => {
    const { onUrl, show } = setup("http://localhost:3000/");
    fireEvent.load(frame()!);
    submit("nope");
    expect(progress()).toBeNull();
    submit("4000");
    expect(onUrl).toHaveBeenCalledWith("http://localhost:4000/");
    show("http://localhost:4000/");
    expect(progress()).not.toBeNull();
  });

  it("follows the tab's address when the parent changes it", () => {
    const { show } = setup("http://localhost:3000/");
    fireEvent.change(address(), { target: { value: "half typed" } });
    show("https://example.com/");
    expect(address().value).toBe("https://example.com/");
  });

  it("does not ask for spelling or capital letters in an address", () => {
    setup("");
    expect(address().getAttribute("spellcheck")).toBe("false");
    expect(address().getAttribute("autocapitalize")).toBe("off");
  });
});

describe("Browser: reload", () => {
  it("loads the frame again when the address in front is submitted once more", () => {
    const { onUrl } = setup("http://localhost:3000/");
    const before = frame();
    fireEvent.load(before!);
    submit("localhost:3000");
    expect(onUrl).not.toHaveBeenCalled();
    expect(frame()).not.toBe(before);
    expect(frame()?.getAttribute("src")).toBe("http://localhost:3000/");
    expect(progress()).not.toBeNull();
  });

  it("loads the frame again from the Reload button", () => {
    const { onUrl } = setup("http://localhost:3000/");
    const before = frame();
    fireEvent.load(before!);
    expect(progress()).toBeNull();
    fireEvent.click(reloadButton());
    expect(frame()).not.toBe(before);
    expect(progress()).not.toBeNull();
    expect(onUrl).not.toHaveBeenCalled();
    fireEvent.load(frame()!);
    expect(progress()).toBeNull();
  });

  it("does not submit the address form from the bar's buttons", () => {
    const { onUrl } = setup("http://localhost:3000/");
    fireEvent.change(address(), { target: { value: "4000" } });
    expect(reloadButton().getAttribute("type")).toBe("button");
    expect(externalButton().getAttribute("type")).toBe("button");
    fireEvent.click(reloadButton());
    expect(onUrl).not.toHaveBeenCalled();
    expect(address().value).toBe("4000");
  });

  it("reads the headers again on reload, so a site that stopped refusing shows", async () => {
    request.mockImplementation(async () => exec(REFUSED));
    setup("https://example.com/");
    await settle();
    expect(frame()).toBeNull();
    request.mockImplementation(async () => exec(ALLOWED));
    fireEvent.click(reloadButton());
    await settle();
    expect(request).toHaveBeenCalledTimes(2);
    expect(frame()?.getAttribute("src")).toBe("https://example.com/");
  });
});

describe("Browser: system browser", () => {
  it("opens the tab's address, not what is being typed", () => {
    setup("http://localhost:3000/");
    fireEvent.change(address(), { target: { value: "example.com" } });
    fireEvent.click(externalButton());
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("http://localhost:3000/");
  });
});

describe("Browser: selecting the address", () => {
  it("selects the whole address when the bar gets the keyboard", () => {
    setup("http://localhost:3000/");
    const field = address();
    field.setSelectionRange(3, 3);
    fireEvent.focus(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(field.value.length);
  });

  it("selects the whole address on a click into the bar", () => {
    setup("http://localhost:3000/");
    const field = address();
    fireEvent.mouseDown(field);
    // The browser focuses the field between the press and the release, with the caret where the click was.
    field.focus();
    field.setSelectionRange(5, 5);
    fireEvent.mouseUp(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(field.value.length);
  });

  it("keeps a part of the address the user dragged over", () => {
    setup("http://localhost:3000/");
    const field = address();
    fireEvent.mouseDown(field);
    field.focus();
    field.setSelectionRange(7, 16);
    fireEvent.mouseUp(field);
    expect(field.selectionStart).toBe(7);
    expect(field.selectionEnd).toBe(16);
  });

  it("leaves the caret where a second click puts it", () => {
    setup("http://localhost:3000/");
    const field = address();
    field.focus();
    fireEvent.mouseDown(field);
    field.setSelectionRange(5, 5);
    fireEvent.mouseUp(field);
    expect(field.selectionStart).toBe(5);
    expect(field.selectionEnd).toBe(5);
  });
});

describe("Browser: an address kept from an older version", () => {
  it("shows it as typed, in a frame without a host name", async () => {
    setup("not a url");
    await settle();
    expect(address().value).toBe("not a url");
    expect(frame()?.getAttribute("src")).toBe("not a url");
    expect(frame()?.getAttribute("title")).toBe("Web page");
  });
});
