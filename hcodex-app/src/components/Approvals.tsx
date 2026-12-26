/** The cards above the composer: every question of the server that waits for the user. */
import { useState, type FormEvent, type ReactNode } from "react";
import { agentLabel, displayCommand, useItems, useThread, type Answer, type Approval } from "../lib/store";
import { fieldProblem, formContent, grantOf, initialValues, permissionLines, readForm, toolApproval, type FormField, type FormValues, type ToolApproval } from "../lib/questions";
import { openExternal } from "../lib/open";
import type { ToolRequestUserInputQuestion } from "../protocol/v2/ToolRequestUserInputQuestion";

type Of<K extends Approval["kind"]> = Extract<Approval, { kind: K }>;
type Resolve = (answer: Answer) => void;

/** How many paths a question about a change lists before it only counts the rest. */
const APPROVAL_FILES = 6;

/** What a question is about: the command as typed, the host to reach, or the files of the change. */
function ApprovalSubject({ approval, who }: { approval: Of<"command"> | Of<"file">; who: string }) {
  const items = useItems(approval.threadId);
  if (approval.kind === "command") {
    const net = approval.params.networkApprovalContext;
    if (net) {
      return (
        <>
          <div className="small">{who} wants to reach:</div>
          <pre className="mono small">
            {net.host} ({net.protocol})
          </pre>
        </>
      );
    }
    const raw = approval.params.command ?? null;
    // Without the shell wrapper, as the transcript shows it; the whole line is the tooltip.
    const shown = raw == null ? "(command)" : displayCommand(raw);
    return (
      <>
        <div className="small">{who} wants to run:</div>
        <pre className="mono small" title={raw != null && shown !== raw ? raw : undefined}>
          {shown}
        </pre>
      </>
    );
  }
  // The change itself arrived as an item before the question about it.
  const { itemId, turnId, grantRoot } = approval.params;
  let paths: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const { item } = items[i];
    if (item.id !== itemId || item.type !== "fileChange" || (items[i].turnId ?? turnId) !== turnId) continue;
    paths = item.changes.map((c) => c.path);
    break;
  }
  const what = paths.length === 0 ? "files" : paths.length === 1 ? "a file:" : `${paths.length} files:`;
  return (
    <>
      <div className="small">
        {who} wants to change {what}
      </div>
      {paths.length > 0 && (
        <pre className="mono small">
          {paths.slice(0, APPROVAL_FILES).join("\n")}
          {paths.length > APPROVAL_FILES && `\n… and ${paths.length - APPROVAL_FILES} more`}
        </pre>
      )}
      {grantRoot && (
        <div className="muted small">
          Allow for session lets it write under <span className="mono">{grantRoot}</span> without asking again.
        </div>
      )}
    </>
  );
}

/** A command to run or files to change. */
function DecisionCard({ approval, who }: { approval: Of<"command"> | Of<"file">; who: string }) {
  const { resolve } = approval;
  return (
    <div className="approval">
      <ApprovalSubject approval={approval} who={who} />
      {approval.params.reason && <div className="muted small">{approval.params.reason}</div>}
      <div className="row">
        <button className="primary" onClick={() => resolve("accept")}>
          Allow
        </button>
        <button onClick={() => resolve("acceptForSession")}>Allow for session</button>
        <button className="danger" onClick={() => resolve("decline")}>
          Deny
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- MCP servers

const accept = (content: { [key: string]: ReturnType<typeof formContent>[string] } | null, persist?: "session" | "always"): Answer => ({
  action: "accept",
  content,
  _meta: persist ? { persist } : null,
});
const DECLINE: Answer = { action: "decline", content: null, _meta: null };

/** "May this tool run", with only the lasting grants the server says it takes. */
function ToolCard({ message, tool, resolve }: { message: string; tool: ToolApproval; resolve: Resolve }) {
  return (
    <div className="approval">
      <div className="small">{message}</div>
      {tool.params.length > 0 && <pre className="mono small">{tool.params.map((p) => `${p.name}: ${p.value}`).join("\n")}</pre>}
      {tool.description && <div className="muted small">{tool.description}</div>}
      <div className="row">
        <button className="primary" onClick={() => resolve(accept(null))}>
          Allow
        </button>
        {tool.session && <button onClick={() => resolve(accept(null, "session"))}>Allow for session</button>}
        {tool.always && <button onClick={() => resolve(accept(null, "always"))}>Always allow</button>}
        <button className="danger" onClick={() => resolve(DECLINE)}>
          Deny
        </button>
      </div>
    </div>
  );
}

/** A page the server wants the user to visit. It opens on a click only, and nowhere else. */
function AddressCard({ server, message, url, resolve }: { server: string; message: string; url: string; resolve: Resolve }) {
  const opens = /^https?:\/\//i.test(url);
  return (
    <div className="approval">
      <div className="small">{server} asks you to visit a page:</div>
      <div className="small">{message}</div>
      <pre className="mono small">{url}</pre>
      {!opens && <div className="muted small">This is not a web address, so the app does not open it.</div>}
      <div className="row">
        {opens && (
          <button className="primary" onClick={() => openExternal(url)}>
            Open in the browser
          </button>
        )}
        <button onClick={() => resolve(accept(null))}>Done</button>
        <button className="danger" onClick={() => resolve(DECLINE)}>
          Decline
        </button>
      </div>
    </div>
  );
}

function FieldInput({ field, value, onChange }: { field: FormField; value: string | boolean; onChange: (v: string | boolean) => void }) {
  if (field.type === "boolean") {
    return (
      <label className="ask-check small">
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        <span>
          {field.label}
          {field.help && <span className="muted"> {field.help}</span>}
        </span>
      </label>
    );
  }
  return (
    <label className="ask-field small">
      <span>
        {field.label}
        {!field.required && <span className="muted"> (optional)</span>}
      </span>
      {field.type === "choice" ? (
        <select value={String(value)} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {field.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        // Numbers are typed as text: a number input drops what it cannot read without a word.
        <input value={String(value)} inputMode={field.type === "number" ? "decimal" : undefined} onChange={(e) => onChange(e.target.value)} />
      )}
      {field.help && <span className="muted">{field.help}</span>}
    </label>
  );
}

/** A form of an MCP server; without a field it is a plain yes or no. */
function FormCard({ server, message, fields, resolve }: { server: string; message: string; fields: FormField[]; resolve: Resolve }) {
  const [values, setValues] = useState<FormValues>(() => initialValues(fields));
  const [problem, setProblem] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const wrong = fields.map((f) => fieldProblem(f, values[f.key])).find((p) => p != null);
    if (wrong) setProblem(wrong);
    else resolve(accept(formContent(fields, values)));
  };
  return (
    <form className="approval" onSubmit={submit}>
      <div className="small">{server} asks:</div>
      <div className="small">{message}</div>
      {fields.map((f) => (
        <FieldInput
          key={f.key}
          field={f}
          value={values[f.key]}
          onChange={(v) => {
            setProblem("");
            setValues((all) => ({ ...all, [f.key]: v }));
          }}
        />
      ))}
      {problem && (
        <div className="error small" role="alert">
          {problem}
        </div>
      )}
      <div className="row">
        <button className="primary">{fields.length ? "Submit" : "Accept"}</button>
        <button type="button" className="danger" onClick={() => resolve(DECLINE)}>
          Decline
        </button>
      </div>
    </form>
  );
}

function ElicitationCard({ approval }: { approval: Of<"elicitation"> }) {
  const { params, resolve } = approval;
  if (params.mode === "url") return <AddressCard server={params.serverName} message={params.message} url={params.url} resolve={resolve} />;
  const tool = toolApproval(params._meta);
  if (tool) return <ToolCard message={params.message} tool={tool} resolve={resolve} />;
  const fields = readForm(params.requestedSchema);
  // The store declines a form it cannot read before it gets here.
  return <FormCard server={params.serverName} message={params.message} fields={typeof fields === "string" ? [] : fields} resolve={resolve} />;
}

// ---------------------------------------------------------------- questions of the agent

/** The answer the terminal app gives for "something else"; the text itself goes with it as a note. */
const OTHER = "None of the above";

type Reply = { picked: string | null; note: string };
const NO_REPLY: Reply = { picked: null, note: "" };

function answersOf(reply: Reply): string[] {
  const note = reply.note.trim();
  return [...(reply.picked != null ? [reply.picked] : []), ...(note ? [`user_note: ${note}`] : [])];
}

/** Answered: a choice was made, and the text that "something else" stands for is there. */
const isAnswered = (reply: Reply) => (reply.picked != null && reply.picked !== OTHER) || !!reply.note.trim();

function Question({ question, name, reply, setReply }: { question: ToolRequestUserInputQuestion; name: string; reply: Reply; setReply: (r: Reply) => void }) {
  const options = question.options ?? [];
  const note = (
    <input
      type={question.isSecret ? "password" : "text"}
      aria-label={options.length ? `Other answer to: ${question.question}` : question.question}
      autoComplete="off"
      value={reply.note}
      onChange={(e) => setReply({ ...reply, note: e.target.value })}
    />
  );
  return (
    <fieldset className="ask-question small">
      <legend>
        {question.header && <span className="muted">{question.header} · </span>}
        {question.question}
      </legend>
      {options.map((o) => (
        <label key={o.label} className="ask-check">
          <input type="radio" name={name} checked={reply.picked === o.label} onChange={() => setReply({ picked: o.label, note: "" })} />
          <span>
            {o.label}
            {o.description && <span className="muted"> {o.description}</span>}
          </span>
        </label>
      ))}
      {options.length > 0 && question.isOther && (
        <label className="ask-check">
          <input type="radio" name={name} checked={reply.picked === OTHER} onChange={() => setReply({ picked: OTHER, note: reply.note })} />
          <span>Something else</span>
        </label>
      )}
      {(options.length === 0 || reply.picked === OTHER) && note}
    </fieldset>
  );
}

/** Questions of the agent itself. "Skip" lets it go on without an answer. */
function InputCard({ approval, who }: { approval: Of<"input">; who: string }) {
  const { questions } = approval.params;
  const { resolve } = approval;
  const [replies, setReplies] = useState<Record<string, Reply>>({});
  const replyTo = (id: string) => replies[id] ?? NO_REPLY;
  const complete = questions.every((q) => isAnswered(replyTo(q.id)));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (complete) resolve({ answers: Object.fromEntries(questions.map((q) => [q.id, { answers: answersOf(replyTo(q.id)) }])) });
  };
  return (
    <form className="approval" onSubmit={submit}>
      <div className="small">{who} asks:</div>
      {questions.map((q) => (
        <Question key={q.id} question={q} name={`${approval.key}:${q.id}`} reply={replyTo(q.id)} setReply={(r) => setReplies((all) => ({ ...all, [q.id]: r }))} />
      ))}
      <div className="row">
        <button className="primary" disabled={!complete}>
          Answer
        </button>
        <button type="button" className="danger" onClick={() => resolve({ answers: {} })}>
          Skip
        </button>
      </div>
    </form>
  );
}

function PermissionsCard({ approval, who }: { approval: Of<"permissions">; who: string }) {
  const { params, resolve } = approval;
  const grant = grantOf(params.permissions);
  const lines = permissionLines(params.permissions);
  return (
    <div className="approval">
      <div className="small">{who} asks for more access:</div>
      <pre className="mono small">{lines.join("\n") || "(nothing named)"}</pre>
      {params.reason && <div className="muted small">{params.reason}</div>}
      <div className="row">
        <button className="primary" onClick={() => resolve({ permissions: grant, scope: "turn" })}>
          Allow
        </button>
        <button onClick={() => resolve({ permissions: grant, scope: "session" })}>Allow for session</button>
        <button className="danger" onClick={() => resolve({ permissions: {}, scope: "turn" })}>
          Deny
        </button>
      </div>
    </div>
  );
}

export function ApprovalView({ approval }: { approval: Approval }): ReactNode {
  const thread = useThread(approval.threadId);
  const who = thread && thread.parentId ? agentLabel(thread) : "hcodex";
  switch (approval.kind) {
    case "command":
    case "file":
      return <DecisionCard approval={approval} who={who} />;
    case "elicitation":
      return <ElicitationCard approval={approval} />;
    case "input":
      return <InputCard approval={approval} who={who} />;
    case "permissions":
      return <PermissionsCard approval={approval} who={who} />;
  }
}
