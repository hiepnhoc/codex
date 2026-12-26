import { describe, expect, it } from "vitest";
import { cannotAsk, errorText, fieldProblem, formContent, grantOf, initialValues, permissionLines, readForm, toolApproval, type FormField } from "../src/lib/questions";
import type { McpServerElicitationRequestParams } from "../src/protocol/v2/McpServerElicitationRequestParams";
import type { RequestPermissionProfile } from "../src/protocol/v2/RequestPermissionProfile";

const form = (properties: Record<string, unknown>, required?: string[]) => ({ type: "object", properties, ...(required ? { required } : {}) });
const fields = (properties: Record<string, unknown>, required?: string[]) => readForm(form(properties, required)) as FormField[];
const common = { threadId: "t1", turnId: "turn-1", serverName: "github", environmentId: null };

describe("readForm", () => {
  it("reads a form without fields as a plain question", () => {
    expect(readForm(form({}))).toEqual([]);
    expect(readForm({ type: "object" })).toEqual([]);
  });

  it("reads each simple kind of field, with its words, its limits and its start", () => {
    expect(
      fields(
        {
          name: { type: "string", title: "Tên", description: "Như trong hộ chiếu", minLength: 2, maxLength: 40, default: "Người Dùng" },
          age: { type: "integer", minimum: 18, maximum: 99 },
          rate: { type: "number", default: 0.5 },
          agree: { type: "boolean", default: true },
          size: { type: "string", enum: ["s", "m"], enumNames: ["Small", "Medium"], default: "m" },
          color: { type: "string", oneOf: [{ const: "r", title: "Red" }, { const: "g" }] },
        },
        ["name"],
      ),
    ).toEqual([
      { key: "name", label: "Tên", help: "Như trong hộ chiếu", required: true, type: "text", initial: "Người Dùng", min: 2, max: 40 },
      { key: "age", label: "age", help: "", required: false, type: "number", initial: "", min: 18, max: 99, whole: true },
      { key: "rate", label: "rate", help: "", required: false, type: "number", initial: "0.5", min: null, max: null, whole: false },
      { key: "agree", label: "agree", help: "", required: false, type: "boolean", initial: true },
      { key: "size", label: "size", help: "", required: false, type: "choice", initial: "m", options: [{ value: "s", label: "Small" }, { value: "m", label: "Medium" }] },
      { key: "color", label: "color", help: "", required: false, type: "choice", initial: "", options: [{ value: "r", label: "Red" }, { value: "g", label: "g" }] },
    ]);
  });

  it("says which field it cannot draw", () => {
    expect(readForm(form({ labels: { type: "array", items: { type: "string", enum: ["a"] } } }))).toBe('the field "labels" takes a list');
    expect(readForm(form({ nested: { type: "object" } }))).toBe('the field "nested" takes something the app has no input for');
    expect(readForm(form({ odd: null }))).toBe('the field "odd" cannot be read');
  });

  it.each([null, undefined, "x", [], { type: "string" }])("says that %j is no form", (schema) => {
    expect(readForm(schema)).toBe("it is not a form the app can read");
  });
});

describe("the answers of a form", () => {
  const all = fields(
    { name: { type: "string", minLength: 2, maxLength: 4 }, age: { type: "integer", minimum: 18, maximum: 99 }, rate: { type: "number" }, agree: { type: "boolean" }, size: { type: "string", enum: ["s"] } },
    ["name", "age", "agree", "size"],
  );
  const problem = (key: string, value: string | boolean | undefined) => fieldProblem(all.find((f) => f.key === key)!, value);

  it("start as the form says", () => {
    expect(initialValues(all)).toEqual({ name: "", age: "", rate: "", agree: false, size: "" });
  });

  it("are asked for when they are required, and only then", () => {
    expect(problem("name", "")).toBe("name is needed");
    expect(problem("age", "  ")).toBe("age is needed");
    expect(problem("size", undefined)).toBe("size is needed");
    expect(problem("rate", "")).toBeNull();
    // No is an answer.
    expect(problem("agree", false)).toBeNull();
  });

  it("are held to the limits of their field", () => {
    expect(problem("name", "a")).toBe("name needs at least 2 characters");
    expect(problem("name", "abcde")).toBe("name takes at most 4 characters");
    // Two characters, whatever they take to store.
    expect(problem("name", "🚀🚀")).toBeNull();
    expect(problem("age", "17")).toBe("age must be 18 or more");
    expect(problem("age", "100")).toBe("age must be 99 or less");
    expect(problem("age", "18.5")).toBe("age must be a whole number");
    expect(problem("age", "nhiều")).toBe("age must be a number");
    expect(problem("age", " 20 ")).toBeNull();
    expect(problem("rate", "0.25")).toBeNull();
  });

  it("are sent in the form's own types, without what was left empty", () => {
    expect(formContent(all, { name: "Lan", age: " 20 ", rate: "", agree: true, size: "s" })).toEqual({ name: "Lan", age: 20, agree: true, size: "s" });
    expect(formContent(all, { name: "Lan", rate: "  " })).toEqual({ name: "Lan", agree: false });
  });
});

describe("toolApproval", () => {
  const meta = { codex_approval_kind: "mcp_tool_call" };

  it("is nothing for a form without the mark of an approval", () => {
    expect(toolApproval(null)).toBeNull();
    expect(toolApproval({ persist: "always" })).toBeNull();
    expect(toolApproval({ codex_approval_kind: "tool_suggestion" })).toBeNull();
  });

  it.each([
    [undefined, false, false],
    ["session", true, false],
    ["always", false, true],
    [["session", "always"], true, true],
    [["session"], true, false],
    ["forever", false, false],
  ])("offers the lasting grants of persist %j and no other", (persist, session, always) => {
    expect(toolApproval({ ...meta, persist })).toMatchObject({ session, always });
  });

  it("shows the parameters as the server words them, else as they are", () => {
    expect(toolApproval({ ...meta, tool_description: "Opens an issue", tool_params: { title: "Lỗi", n: 2, tags: ["a"] } })).toMatchObject({
      description: "Opens an issue",
      params: [
        { name: "title", value: "Lỗi" },
        { name: "n", value: "2" },
        { name: "tags", value: '["a"]' },
      ],
    });
    expect(
      toolApproval({ ...meta, tool_params: { title: "x" }, tool_params_display: [{ name: "title", value: "Lỗi", display_name: "Title" }] })?.params,
    ).toEqual([{ name: "Title", value: "Lỗi" }]);
  });
});

describe("cannotAsk", () => {
  const ask = (over: object) => cannotAsk({ ...common, _meta: null, message: "?", ...over } as McpServerElicitationRequestParams);

  it("lets through what has a card", () => {
    expect(ask({ mode: "url", url: "https://example.dev", elicitationId: "e1" })).toBeNull();
    expect(ask({ mode: "form", requestedSchema: form({}) })).toBeNull();
    expect(ask({ mode: "form", requestedSchema: form({ name: { type: "string" } }) })).toBeNull();
    expect(ask({ mode: "openai/form", requestedSchema: form({ name: { type: "string" } }) })).toBeNull();
    // An approval needs no field, whatever else its form says.
    expect(ask({ mode: "form", _meta: { codex_approval_kind: "mcp_tool_call" }, requestedSchema: null })).toBeNull();
  });

  it("gives the reason for what has none", () => {
    expect(ask({ mode: "form", requestedSchema: form({ labels: { type: "array" } }) })).toBe('the field "labels" takes a list');
    expect(ask({ mode: "openaiForm", requestedSchema: "x" })).toBe("it is not a form the app can read");
    expect(ask({ mode: "user_verification" })).toBe('the app does not know questions of the kind "user_verification"');
  });
});

describe("permissions", () => {
  const asked: RequestPermissionProfile = {
    network: { enabled: true },
    fileSystem: {
      read: ["/etc/hosts"],
      write: ["/tmp/out"],
      entries: [
        { path: { type: "path", path: "/tmp/out" }, access: "write" },
        { path: { type: "glob_pattern", pattern: "/work/**/*.log" }, access: "read" },
        { path: { type: "special", value: { kind: "root" } }, access: "read" },
        { path: { type: "special", value: { kind: "project_roots", subpath: "build" } }, access: "write" },
        { path: { type: "path", path: "/work/.env" }, access: "deny" },
      ],
    },
  };

  it("are listed one per line, each once", () => {
    expect(permissionLines(asked)).toEqual([
      "Use the network",
      "Read /etc/hosts",
      "Write /tmp/out",
      "Read /work/**/*.log",
      "Read the whole disk",
      "Write the workspace: build",
      "No access to /work/.env",
    ]);
    expect(permissionLines({ network: null, fileSystem: null })).toEqual([]);
    expect(permissionLines({ network: { enabled: false }, fileSystem: null })).toEqual([]);
  });

  it("are granted as they were asked for, without what was not", () => {
    expect(grantOf(asked)).toEqual(asked);
    expect(grantOf({ network: { enabled: true }, fileSystem: null })).toEqual({ network: { enabled: true } });
    expect(grantOf({ network: null, fileSystem: null })).toEqual({});
  });
});

describe("errorText", () => {
  it("keeps the provider's own words under the message, once", () => {
    expect(errorText({ message: "stream disconnected", additionalDetails: "429: hết hạn mức" }, "x")).toBe("stream disconnected\n429: hết hạn mức");
    expect(errorText({ message: "failed: 429", additionalDetails: "429" }, "x")).toBe("failed: 429");
    expect(errorText({ message: "failed", additionalDetails: "  " }, "x")).toBe("failed");
  });

  it("falls back when there is no message", () => {
    expect(errorText(null, "turn failed")).toBe("turn failed");
    expect(errorText({ message: "", additionalDetails: null }, "turn failed")).toBe("turn failed");
  });
});
