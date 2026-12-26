// @vitest-environment jsdom
/**
 * The cards for what the server asks besides a command or a file change: each one shows what is
 * asked, and each button gives the answer the protocol wants. The list they wait in, and the
 * requests that never become a card, are in store-wiring.test.tsx.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn() } }));
vi.mock("../src/lib/open", () => ({ openExternal: vi.fn() }));

import { fireEvent, render, screen } from "./dom";
import { ApprovalView } from "../src/components/Approvals";
import { openExternal } from "../src/lib/open";
import type { Answer, Approval } from "../src/lib/store";
import type { McpServerElicitationRequestParams } from "../src/protocol/v2/McpServerElicitationRequestParams";
import type { RequestPermissionProfile } from "../src/protocol/v2/RequestPermissionProfile";
import type { ToolRequestUserInputQuestion } from "../src/protocol/v2/ToolRequestUserInputQuestion";

const open = vi.mocked(openExternal);

/** Shows one question; the answer it gets is what `resolve` was called with. */
function show(question: Pick<Approval, "kind"> & { params: unknown }) {
  const resolve = vi.fn<(answer: Answer) => void>();
  render(<ApprovalView approval={{ key: "7", threadId: "t1", resolve, ...question } as Approval} />);
  return resolve;
}

const card = () => document.querySelector<HTMLElement>(".approval")!;
const lines = () => Array.from(card().querySelectorAll(":scope > div.small, :scope > pre")).map((e) => e.textContent);
const buttons = () => screen.getAllByRole("button").map((b) => b.textContent);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const field = (name: RegExp | string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const problem = () => screen.queryByRole("alert")?.textContent;

const elicitation = (over: Record<string, unknown>) =>
  ({
    kind: "elicitation",
    params: { threadId: "t1", turnId: "turn-1", serverName: "jira", environmentId: null, _meta: null, message: "Tạo việc mới?", ...over } as unknown as McpServerElicitationRequestParams,
  }) as const;
const form = (properties: Record<string, unknown>, required: string[] = []) => elicitation({ mode: "form", requestedSchema: { type: "object", properties, required } });
const DECLINED = { action: "decline", content: null, _meta: null };

describe("a tool of an MCP server that asks to run", () => {
  const toolCall = (meta: Record<string, unknown> = {}) =>
    elicitation({
      mode: "form",
      message: "Allow jira to run create_issue?",
      requestedSchema: { type: "object", properties: {} },
      _meta: { codex_approval_kind: "mcp_tool_call", ...meta },
    });

  it("shows the question, what the tool is given and what it does", () => {
    show(toolCall({ tool_description: "Creates an issue.", tool_params: { title: "Sửa lỗi", count: 2 } }));
    expect(lines()).toEqual(["Allow jira to run create_issue?", "title: Sửa lỗi\ncount: 2", "Creates an issue."]);
  });

  it.each([
    [undefined, ["Allow", "Deny"]],
    ["session", ["Allow", "Allow for session", "Deny"]],
    ["always", ["Allow", "Always allow", "Deny"]],
    [["session", "always"], ["Allow", "Allow for session", "Always allow", "Deny"]],
  ])("offers only the lasting grants the request lists: %j", (persist, names) => {
    show(toolCall({ persist }));
    expect(buttons()).toEqual(names);
  });

  it.each([
    ["Allow", { action: "accept", content: null, _meta: null }],
    ["Allow for session", { action: "accept", content: null, _meta: { persist: "session" } }],
    ["Always allow", { action: "accept", content: null, _meta: { persist: "always" } }],
    ["Deny", DECLINED],
  ])("answers a click on %s", (name, answer) => {
    const resolve = show(toolCall({ persist: ["session", "always"] }));
    press(name);
    expect(resolve.mock.calls).toEqual([[answer]]);
  });
});

describe("a page an MCP server wants visited", () => {
  const page = (url: string) => elicitation({ mode: "url", message: "Đăng nhập để tiếp tục", url, elicitationId: "e1" });

  it("shows the address and opens nothing by itself", () => {
    show(page("https://jira.example.com/oauth?x=1"));
    expect(lines()).toEqual(["jira asks you to visit a page:", "Đăng nhập để tiếp tục", "https://jira.example.com/oauth?x=1"]);
    expect(open).not.toHaveBeenCalled();
    expect(document.querySelector("a")).toBeNull();
  });

  it("opens it in the browser on a click, and stays until the user says how it went", () => {
    const resolve = show(page("https://jira.example.com/oauth?x=1"));
    press("Open in the browser");
    expect(open.mock.calls).toEqual([["https://jira.example.com/oauth?x=1"]]);
    expect(resolve).not.toHaveBeenCalled();
    press("Done");
    expect(resolve.mock.calls).toEqual([[{ action: "accept", content: null, _meta: null }]]);
  });

  it("can be declined without a visit", () => {
    const resolve = show(page("https://jira.example.com/oauth"));
    press("Decline");
    expect(resolve.mock.calls).toEqual([[DECLINED]]);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(["file:///C:/work/a.exe", "javascript:alert(1)", "ms-settings:privacy"])("offers no way to open %s, and says why", (url) => {
    show(page(url));
    expect(buttons()).toEqual(["Done", "Decline"]);
    expect(lines()).toContain("This is not a web address, so the app does not open it.");
  });
});

describe("a form of an MCP server", () => {
  it("without a field is a yes or no", () => {
    const resolve = show(form({}));
    expect(lines()).toEqual(["jira asks:", "Tạo việc mới?"]);
    expect(buttons()).toEqual(["Accept", "Decline"]);
    press("Accept");
    expect(resolve.mock.calls).toEqual([[{ action: "accept", content: {}, _meta: null }]]);
  });

  it("sends each field in the type the form asks for, and leaves out what was left empty", () => {
    const resolve = show(
      form(
        {
          title: { type: "string", title: "Tiêu đề" },
          points: { type: "integer", title: "Points", minimum: 1 },
          ratio: { type: "number" },
          urgent: { type: "boolean", title: "Urgent" },
          kind: { type: "string", title: "Kind", enum: ["bug", "task"], enumNames: ["Lỗi", "Việc"] },
          note: { type: "string", title: "Note" },
        },
        ["title"],
      ),
    );
    type(field(/^Tiêu đề/), "Sửa lỗi đăng nhập");
    type(field(/^Points/), "3");
    type(field(/^ratio/), "0.5");
    fireEvent.click(field(/^Urgent/));
    type(field(/^Kind/), "bug");
    press("Submit");
    expect(resolve.mock.calls).toEqual([
      [{ action: "accept", content: { title: "Sửa lỗi đăng nhập", points: 3, ratio: 0.5, urgent: true, kind: "bug" }, _meta: null }],
    ]);
  });

  it("starts from the form's own defaults, and says which fields may stay empty", () => {
    show(form({ a: { type: "string", title: "First", default: "có sẵn" }, b: { type: "boolean", title: "Second", default: true } }, ["a"]));
    expect(field("First").value).toBe("có sẵn");
    expect(field("Second").checked).toBe(true);
    expect(card().textContent).not.toContain("(optional)");
  });

  it("does not send an answer the form would refuse, and says what is wrong until it is changed", () => {
    const resolve = show(form({ points: { type: "integer", title: "Points", minimum: 1 } }, ["points"]));
    press("Submit");
    expect(problem()).toBe("Points is needed");
    type(field("Points"), "nhiều");
    expect(problem()).toBeUndefined();
    press("Submit");
    expect(problem()).toBe("Points must be a number");
    expect(resolve).not.toHaveBeenCalled();
    type(field("Points"), "2");
    press("Submit");
    expect(resolve.mock.calls).toEqual([[{ action: "accept", content: { points: 2 }, _meta: null }]]);
  });

  it("is declined without its fields, however they are filled", () => {
    const resolve = show(form({ title: { type: "string" } }, ["title"]));
    press("Decline");
    expect(resolve.mock.calls).toEqual([[DECLINED]]);
  });
});

describe("questions of the agent", () => {
  const ask = (...questions: Array<Partial<ToolRequestUserInputQuestion>>) =>
    ({
      kind: "input",
      params: {
        threadId: "t1",
        turnId: "turn-1",
        itemId: "i1",
        isBlocking: true,
        autoResolutionMs: null,
        questions: questions.map((q, i) => ({ id: `q${i + 1}`, header: "", question: `Question ${i + 1}?`, isOther: false, isSecret: false, options: null, ...q })),
      },
    }) as const;
  const options = [
    { label: "Giữ nguyên", description: "nothing changes" },
    { label: "Viết lại", description: "" },
  ];
  const answer = () => screen.getByRole<HTMLButtonElement>("button", { name: "Answer" });

  it("take a choice for each, and can be answered only when all have one", () => {
    const resolve = show(ask({ header: "Scope", question: "What to do?", options }, { options }));
    expect(card().querySelector("legend")!.textContent).toBe("Scope · What to do?");
    expect(answer().disabled).toBe(true);
    fireEvent.click(screen.getAllByLabelText(/^Viết lại/)[0]);
    expect(answer().disabled).toBe(true);
    fireEvent.click(screen.getAllByLabelText(/^Giữ nguyên/)[1]);
    fireEvent.click(answer());
    expect(resolve.mock.calls).toEqual([[{ answers: { q1: { answers: ["Viết lại"] }, q2: { answers: ["Giữ nguyên"] } } }]]);
  });

  it("offer a free answer only where the question allows one", () => {
    show(ask({ options }));
    expect(screen.queryByLabelText("Something else")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("send a free answer the way the terminal app does: none of the choices, and a note", () => {
    const resolve = show(ask({ question: "What to do?", isOther: true, options }));
    fireEvent.click(field("Something else"));
    // "Something else" says nothing by itself.
    expect(answer().disabled).toBe(true);
    type(field("Other answer to: What to do?"), "  chỉ sửa tệp a.ts ");
    fireEvent.click(answer());
    expect(resolve.mock.calls).toEqual([[{ answers: { q1: { answers: ["None of the above", "user_note: chỉ sửa tệp a.ts"] } } }]]);
  });

  it("take text where there is nothing to choose from, hidden when it is a secret", () => {
    const resolve = show(ask({ question: "Name?" }, { question: "Pin?", isSecret: true }));
    expect(field("Name?").type).toBe("text");
    expect(field("Pin?").type).toBe("password");
    type(field("Name?"), "Người Dùng");
    type(field("Pin?"), "0000");
    fireEvent.click(answer());
    expect(resolve.mock.calls).toEqual([[{ answers: { q1: { answers: ["user_note: Người Dùng"] }, q2: { answers: ["user_note: 0000"] } } }]]);
  });

  it("can be skipped, which lets the agent go on without an answer", () => {
    const resolve = show(ask({ options }));
    press("Skip");
    expect(resolve.mock.calls).toEqual([[{ answers: {} }]]);
  });
});

describe("more access for a command", () => {
  const permissions = {
    network: { enabled: true },
    fileSystem: { read: null, write: ["C:\\work\\out"], entries: [{ path: { type: "special", value: { kind: "tmpdir" } }, access: "read" }] },
  } as unknown as RequestPermissionProfile;
  const access = { kind: "permissions", params: { threadId: "t1", turnId: "turn-1", itemId: "i1", environmentId: null, startedAtMs: 0, cwd: "C:\\work", reason: "Ghi kết quả", permissions } } as const;

  it("names what is asked for, one line each, and why", () => {
    show(access);
    expect(lines()).toEqual(["hcodex asks for more access:", "Use the network\nWrite C:\\work\\out\nRead the temporary folder", "Ghi kết quả"]);
  });

  it.each([
    ["Allow", { permissions, scope: "turn" }],
    ["Allow for session", { permissions, scope: "session" }],
    ["Deny", { permissions: {}, scope: "turn" }],
  ])("answers a click on %s", (name, answer) => {
    const resolve = show(access);
    press(name);
    expect(resolve.mock.calls).toEqual([[answer]]);
  });
});
