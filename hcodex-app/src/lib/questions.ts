/**
 * What the server asks of the user besides "may this command run": the forms and addresses of
 * MCP servers, the approval of an MCP tool, and permissions a command is missing. Pure
 * functions that read the requests; the cards are in `components/Approvals.tsx`.
 */
import type { FileSystemPath } from "../protocol/v2/FileSystemPath";
import type { GrantedPermissionProfile } from "../protocol/v2/GrantedPermissionProfile";
import type { McpServerElicitationRequestParams } from "../protocol/v2/McpServerElicitationRequestParams";
import type { RequestPermissionProfile } from "../protocol/v2/RequestPermissionProfile";
import type { TurnError } from "../protocol/v2/TurnError";
import type { JsonValue } from "../protocol/serde_json/JsonValue";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const textOr = <T>(v: unknown, other: T) => (typeof v === "string" ? v : other);
const numberOrNull = (v: unknown) => (typeof v === "number" ? v : null);

// ---------------------------------------------------------------- forms

/** One field of a form, as the card draws it. The answers are kept as text, or as true/false. */
export type FormField = { key: string; label: string; help: string; required: boolean } & (
  | { type: "text"; initial: string; min: number | null; max: number | null }
  | { type: "number"; initial: string; min: number | null; max: number | null; whole: boolean }
  | { type: "boolean"; initial: boolean }
  | { type: "choice"; initial: string; options: Array<{ value: string; label: string }> }
);

export type FormValues = Record<string, string | boolean>;

/** The choices of a single-choice field, in either of the two ways the protocol writes them. */
function optionsOf(schema: Record<string, unknown>) {
  if (Array.isArray(schema.enum)) {
    const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
    return schema.enum.map((v, i) => ({ value: String(v), label: textOr(names[i], String(v)) }));
  }
  if (Array.isArray(schema.oneOf)) {
    return schema.oneOf.filter(isRecord).map((o) => ({ value: String(o.const), label: textOr(o.title, String(o.const)) }));
  }
  return null;
}

/**
 * The fields of a form, or, as a string, why the app cannot draw it. An empty list is a plain
 * yes-or-no question.
 */
export function readForm(schema: unknown): FormField[] | string {
  if (!isRecord(schema) || schema.type !== "object") return "it is not a form the app can read";
  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields: FormField[] = [];
  for (const [key, s] of Object.entries(isRecord(schema.properties) ? schema.properties : {})) {
    if (!isRecord(s)) return `the field "${key}" cannot be read`;
    const common = { key, label: textOr(s.title, key), help: textOr(s.description, ""), required: required.includes(key) };
    const options = s.type === "string" ? optionsOf(s) : null;
    if (options) {
      fields.push({ ...common, type: "choice", initial: textOr(s.default, ""), options });
    } else if (s.type === "string") {
      fields.push({ ...common, type: "text", initial: textOr(s.default, ""), min: numberOrNull(s.minLength), max: numberOrNull(s.maxLength) });
    } else if (s.type === "number" || s.type === "integer") {
      const initial = typeof s.default === "number" ? String(s.default) : "";
      fields.push({ ...common, type: "number", initial, min: numberOrNull(s.minimum), max: numberOrNull(s.maximum), whole: s.type === "integer" });
    } else if (s.type === "boolean") {
      fields.push({ ...common, type: "boolean", initial: s.default === true });
    } else {
      return `the field "${key}" takes ${s.type === "array" ? "a list" : "something the app has no input for"}`;
    }
  }
  return fields;
}

export const initialValues = (fields: FormField[]): FormValues => Object.fromEntries(fields.map((f) => [f.key, f.initial]));

/** What is wrong with an answer, in words for the user; null when it can be sent. */
export function fieldProblem(field: FormField, value: string | boolean | undefined): string | null {
  if (field.type === "boolean") return null;
  const text = String(value ?? "");
  // White space is an answer to a text field, not to the others.
  if (!(field.type === "text" ? text : text.trim())) return field.required ? `${field.label} is needed` : null;
  if (field.type === "number") {
    const n = Number(text);
    if (!Number.isFinite(n)) return `${field.label} must be a number`;
    if (field.whole && !Number.isInteger(n)) return `${field.label} must be a whole number`;
    if (field.min != null && n < field.min) return `${field.label} must be ${field.min} or more`;
    if (field.max != null && n > field.max) return `${field.label} must be ${field.max} or less`;
  }
  if (field.type === "text") {
    // Characters as a person counts them: "ệ" in two code units is still one.
    const length = [...text].length;
    if (field.min != null && length < field.min) return `${field.label} needs at least ${field.min} characters`;
    if (field.max != null && length > field.max) return `${field.label} takes at most ${field.max} characters`;
  }
  return null;
}

/** The answers in the form's own types. A field left empty is left out. */
export function formContent(fields: FormField[], values: FormValues): { [key: string]: JsonValue } {
  const content: { [key: string]: JsonValue } = {};
  for (const f of fields) {
    const value = values[f.key];
    if (f.type === "boolean") content[f.key] = value === true;
    else if (value === undefined || value === "") continue;
    else if (f.type === "number") {
      if (String(value).trim()) content[f.key] = Number(value);
    } else content[f.key] = String(value);
  }
  return content;
}

// ---------------------------------------------------------------- MCP servers

/** What an approval of an MCP tool offers and shows. */
export type ToolApproval = { session: boolean; always: boolean; description: string; params: Array<{ name: string; value: string }> };

const asText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v) ?? "");

/** The approval of an MCP tool travels as a form with these marks; null for any other form. */
export function toolApproval(meta: unknown): ToolApproval | null {
  if (!isRecord(meta) || meta.codex_approval_kind !== "mcp_tool_call") return null;
  const persist = Array.isArray(meta.persist) ? meta.persist : [meta.persist];
  const display = Array.isArray(meta.tool_params_display) ? meta.tool_params_display.filter(isRecord) : [];
  const params = display.length
    ? display.map((p) => ({ name: textOr(p.display_name, textOr(p.name, "")), value: asText(p.value) }))
    : Object.entries(isRecord(meta.tool_params) ? meta.tool_params : {}).map(([name, value]) => ({ name, value: asText(value) }));
  return { session: persist.includes("session"), always: persist.includes("always"), description: textOr(meta.tool_description, ""), params };
}

/** Why the app cannot put this question of an MCP server to the user; null when it can. */
export function cannotAsk(p: McpServerElicitationRequestParams): string | null {
  switch (p.mode) {
    case "url":
      return null;
    case "form":
    case "openai/form":
    case "openaiForm": {
      if (toolApproval(p._meta)) return null;
      const form = readForm(p.requestedSchema);
      return typeof form === "string" ? form : null;
    }
    default:
      // A kind of question newer than this app.
      return `the app does not know questions of the kind "${(p as { mode?: string }).mode ?? ""}"`;
  }
}

// ---------------------------------------------------------------- permissions

const ACCESS_WORD = { read: "Read", write: "Write", deny: "No access to" } as const;

function pathText(path: FileSystemPath): string {
  if (path.type === "path") return path.path;
  if (path.type === "glob_pattern") return path.pattern;
  const v = path.value;
  switch (v.kind) {
    case "root":
      return "the whole disk";
    case "minimal":
      return "the system's own files";
    case "project_roots":
      return v.subpath ? `the workspace: ${v.subpath}` : "the workspace";
    case "tmpdir":
      return "the temporary folder";
    case "slash_tmp":
      return "/tmp";
    case "unknown":
      return v.subpath ? `${v.path}: ${v.subpath}` : v.path;
  }
}

/** What is asked for, one line each. */
export function permissionLines(p: RequestPermissionProfile): string[] {
  const fs = p.fileSystem;
  const lines = [
    ...(p.network?.enabled ? ["Use the network"] : []),
    ...(fs?.read ?? []).map((path) => `${ACCESS_WORD.read} ${path}`),
    ...(fs?.write ?? []).map((path) => `${ACCESS_WORD.write} ${path}`),
    ...(fs?.entries ?? []).map((e) => `${ACCESS_WORD[e.access]} ${pathText(e.path)}`),
  ];
  // The server may list a path both in the old way and among the entries.
  return [...new Set(lines)];
}

/** The answer that grants exactly what was asked for. */
export function grantOf(p: RequestPermissionProfile): GrantedPermissionProfile {
  return { ...(p.network ? { network: p.network } : {}), ...(p.fileSystem ? { fileSystem: p.fileSystem } : {}) };
}

// ---------------------------------------------------------------- errors

/** A turn's error with the provider's own words, which come separately and often say more. */
export function errorText(e: Pick<TurnError, "message" | "additionalDetails"> | null | undefined, otherwise: string): string {
  const message = e?.message || otherwise;
  const details = e?.additionalDetails?.trim();
  return details && !message.includes(details) ? `${message}\n${details}` : message;
}
