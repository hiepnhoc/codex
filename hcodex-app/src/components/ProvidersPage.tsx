import { useCallback, useEffect, useRef, useState } from "react";
import { OPENAI_PROVIDER, type Catalog, type ProviderModels } from "../lib/models";
import {
  DEFAULT_STAYS,
  NO_READER,
  addProvider,
  checkModels,
  credentialReader,
  editProvider,
  isCredentialId,
  keySource,
  makeDefault,
  readConfigFacts,
  removeProvider,
  setModel,
  type ConfigFacts,
  type KeySource,
  type ModelCheck,
  type ProviderDraft,
  type Saved,
} from "../lib/providers";
import { rpc } from "../lib/rpc";
import type { ModelProviderListResponse } from "../protocol/v2/ModelProviderListResponse";
import type { ModelProviderSummary } from "../protocol/v2/ModelProviderSummary";
import { Icon } from "./Icon";
import { ProviderEditor } from "./ProviderEditor";

type Props = {
  catalog: Catalog;
  cwd: string;
  /** hcodex home, where pasted keys are stored. */
  home: string;
  /** Called after every change, for the model picker to list the providers again. */
  onCatalogChanged: () => void;
};

type Note = { tone: "ok" | "warn" | "bad"; text: string };
type RowData = { id: string; listed?: ProviderModels; summary?: ModelProviderSummary };

const REMOVE_ARMED_MS = 4000;
/** How every outcome of "Make default" starts. */
const NOW_DEFAULT = "Now the default";

const ok = (text: string): Note => ({ tone: "ok", text });
const warn = (text: string): Note => ({ tone: "warn", text });
const bad = (text: string): Note => ({ tone: "bad", text });
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** An error's text as part of a sentence that goes on after it. */
const clause = (text: string) => text.replace(/[.\s]+$/, "");
const count = (n: number) => `${n} model${n === 1 ? "" : "s"}`;
const noteClass = (n: Note) => (n.tone === "ok" ? "provider-note" : `provider-note ${n.tone}`);

const keyText = (s: KeySource) =>
  s.kind === "env" ? `reads $${s.name}` : s.kind === "stored" ? "a key is stored" : s.kind === "external" ? "signs in its own way" : "no key";

/** The providers of the model picker, and the forms that add, change and remove them. */
export function ProvidersPage({ catalog, cwd, home, onCatalogChanged }: Props) {
  const [list, setList] = useState<ModelProviderListResponse | null>(null);
  const [error, setError] = useState("");
  const [facts, setFacts] = useState<ConfigFacts | null>(null);
  /** The hcodex program that reads stored keys back; null when none is known. */
  const [reader, setReader] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  /** What is running on a provider right now, by id. */
  const [busy, setBusy] = useState<Record<string, string>>({});
  /** The outcome of the last action on a provider. */
  const [notes, setNotes] = useState<Record<string, Note>>({});
  /** What a provider answered when it was last asked for its models here. */
  const [checks, setChecks] = useState<Record<string, ModelCheck>>({});
  /** Removed here. The catalog still lists them until the app has loaded it again. */
  const [gone, setGone] = useState<string[]>([]);
  /** The outcome of a removal: its row is no longer there to carry it. */
  const [said, setSaid] = useState<Note | null>(null);
  const live = useRef(true);

  const reload = useCallback(async (): Promise<ConfigFacts | null> => {
    const [listed, read] = await Promise.all([
      rpc.request<ModelProviderListResponse>("modelProvider/list", {}).then(
        (r) => ({ r, why: "" }),
        (e) => ({ r: null, why: String(e) }),
      ),
      readConfigFacts(cwd).catch(() => null),
    ]);
    const program = await credentialReader(read);
    if (!live.current) return read;
    if (listed.r) setList(listed.r);
    setError(listed.why);
    if (read) setFacts(read);
    setReader(program);
    return read;
  }, [cwd]);

  useEffect(() => {
    live.current = true;
    reload();
    return () => {
      live.current = false;
    };
  }, [reload]);

  const known = list?.data ?? [];
  const summaryOf = (id: string) => known.find((p) => p.id === id);
  // The config says which provider a new session uses. The server's own answer falls back to
  // openai when the config names none, where hcodex falls back to its local proxy.
  const defaultId = facts?.defaultId ?? catalog.providers[0]?.id ?? list?.defaultProviderId ?? "";
  const rows: RowData[] = [
    ...catalog.providers.filter((p) => !gone.includes(p.id) || summaryOf(p.id)).map((p) => ({ id: p.id, listed: p, summary: summaryOf(p.id) })),
    // A provider added a moment ago is not in the catalog yet.
    ...known.filter((p) => p.id !== OPENAI_PROVIDER && !catalog.providers.some((c) => c.id === p.id)).map((p) => ({ id: p.id, summary: p })),
  ];

  const setNote = (id: string, note: Note | null) =>
    setNotes((all) => {
      const { [id]: _old, ...rest } = all;
      return note ? { ...rest, [id]: note } : rest;
    });

  /** Runs one action on a provider: the row says what is running, then what came of it. */
  const act = async (id: string, doing: string, run: () => Promise<Note | null>) => {
    setSaid(null);
    setBusy((b) => ({ ...b, [id]: doing }));
    let note: Note | null;
    try {
      note = await run();
    } catch (e) {
      note = bad(reason(e));
      // What the server refused may be because the page is behind it.
      await reload();
    }
    if (!live.current) return;
    setNote(id, note);
    setBusy((b) => {
      const { [id]: _done, ...rest } = b;
      return rest;
    });
  };

  /** After a save: shows the provider as the server has it now, then whether it answers. */
  const afterSave = (verb: "Added" | "Saved", saved: Saved, pastedKey: string, keyOnly: boolean) => {
    const { id } = saved.provider;
    return act(id, "Checking…", async () => {
      onCatalogChanged();
      await reload();
      if (saved.keyError) {
        const why = clause(saved.keyError);
        if (verb === "Added") return bad(`Added, but the key was not stored: ${why}. Edit the provider to paste it again.`);
        return bad(keyOnly ? `The key was not changed: ${why}.` : `Saved, but the key was not changed: ${why}.`);
      }
      const check = await checkModels(id, pastedKey);
      if (live.current) setChecks((c) => ({ ...c, [id]: check }));
      if (saved.keyLeft) return warn(`Saved, but the stored key it no longer uses could not be deleted: ${clause(saved.keyLeft)}.`);
      if ("error" in check) return warn(`${verb}, but its models could not be listed: ${clause(check.error)}. The provider is saved as it is.`);
      return ok(`${verb}. ${count(check.models.length)}.`);
    });
  };

  const pasted = (draft: ProviderDraft) => (draft.key.kind === "paste" ? draft.key.key : "");

  const add = async (draft: ProviderDraft) => {
    setSaid(null);
    const saved = await addProvider({ home, reader }, draft);
    setAdding(false);
    void afterSave("Added", saved, pasted(draft), false);
  };

  const change = (provider: ModelProviderSummary, source: KeySource) => async (draft: ProviderDraft) => {
    setSaid(null);
    const saved = await editProvider({ home, reader }, { provider, source }, draft);
    setEditing(null);
    const keyOnly = draft.name === provider.name && draft.baseUrl === (provider.baseUrl ?? "");
    void afterSave("Saved", saved, pasted(draft), keyOnly);
  };

  const setDefault = (id: string) => {
    // What another row says about being the default stops being so.
    setNotes((all) => Object.fromEntries(Object.entries(all).filter(([, n]) => !n.text.startsWith(NOW_DEFAULT))));
    return act(id, "Making default…", async () => {
      await makeDefault(id);
      try {
        const now = await reload();
        const check = await checkModels(id);
        if (live.current) setChecks((c) => ({ ...c, [id]: check }));
        const old = now?.model;
        // The model stays as it was whenever it cannot be checked against the provider's list:
        // said, because a session of the new default starts on it.
        if ("error" in check) return warn(`${NOW_DEFAULT}, but its models could not be listed: ${clause(check.error)}.${old ? ` The config still has model = "${old}".` : ""}`);
        if (!now) return warn(`${NOW_DEFAULT}, but the config could not be read back: its model was left as it is.`);
        if (!old || check.models.includes(old)) return ok(`${NOW_DEFAULT}.`);
        const next = check.models[0];
        if (!next) return warn(`${NOW_DEFAULT}, but it lists no models. The config still has model = "${old}".`);
        // A default provider with a model it does not have starts no session. The terminal
        // app's /provider writes the two together, and so does this.
        try {
          await setModel(next);
        } catch (e) {
          return warn(`${NOW_DEFAULT}. The config still has model = "${old}", which ${id} does not list, and it could not be changed: ${clause(reason(e))}.`);
        }
        await reload();
        return ok(`${NOW_DEFAULT}. New sessions start on ${next}: ${id} does not list ${old}, the model the config had.`);
      } finally {
        // Once, and after the model moved: the app's picker reads the two together.
        onCatalogChanged();
      }
    });
  };

  const remove = (id: string, stored: boolean) => {
    if (id === defaultId || id === list?.defaultProviderId) {
      setRemoving(null);
      setNote(id, bad(DEFAULT_STAYS));
      return;
    }
    if (removing !== id) {
      setRemoving(id);
      setTimeout(() => setRemoving((armed) => (armed === id ? null : armed)), REMOVE_ARMED_MS);
      return;
    }
    setRemoving(null);
    if (editing === id) setEditing(null);
    void act(id, "Removing…", async () => {
      const { keyError } = await removeProvider(home, id);
      onCatalogChanged();
      setGone((ids) => (ids.includes(id) ? ids : [...ids, id]));
      await reload();
      const left = `A profile file ${id}.config.toml, if there is one, was left as it is.`;
      setSaid(
        keyError
          ? warn(`Removed ${id}, but its stored key could not be deleted: ${clause(keyError)}. ${left}`)
          : ok(`Removed ${id}.${stored ? " Its stored key was deleted." : ""} ${left}`),
      );
      return null;
    });
  };

  const pasteOff = (id?: string) => {
    if (id !== undefined && !isCredentialId(id)) return "No key can be stored for this provider: its id has more than letters, digits, - and _.";
    return reader ? null : `${NO_READER} Use a variable instead.`;
  };

  return (
    <>
      {error && <div className="error small">{error}</div>}
      <div className="providers-head">
        <div className="muted small page-note">Providers the model picker can use. A new session starts on the default one.</div>
        <button
          disabled={adding}
          onClick={() => {
            setAdding(true);
            setEditing(null);
          }}
        >
          <Icon name="plus" size={13} /> Add provider
        </button>
      </div>
      {said && (
        <div role="status" className={`${noteClass(said)} provider-said`}>
          {said.text}
        </div>
      )}
      {adding && (
        <div className="provider-new">
          <ProviderEditor pasteOff={pasteOff()} onSave={add} onCancel={() => setAdding(false)} />
        </div>
      )}

      <div className="list-group">
        {rows.map(({ id, listed, summary }) => {
          const source = summary ? keySource(summary, facts?.stored ?? []) : null;
          const editable = !!summary && summary.canEdit && !!source;
          const isDefault = id === defaultId;
          const working = busy[id];
          const check = checks[id];
          const note = notes[id];
          // What the provider answered here a moment ago is newer than what the catalog has.
          const failed = check ? ("error" in check ? check.error : null) : (listed?.error ?? null);
          const models = check ? ("models" in check ? count(check.models.length) : null) : listed && !listed.error ? count(listed.models.length) : null;
          const facets = [models, summary?.baseUrl, source && keyText(source)].filter(Boolean);
          const fixed = !list || editable ? null : !source ? "Built in: nothing to change here." : "Read-only: its settings come from a config this app cannot write.";
          return (
            <div key={id} className="list-row">
              <div className="list-head provider-head">
                <span className="list-name">{id}</span>
                {summary && summary.name !== id && <span className="provider-name muted small ellipsis">{summary.name}</span>}
                {(working || isDefault) && <span className={working ? "badge" : "badge ok"}>{working ?? "default"}</span>}
                <span className="provider-actions">
                  {list?.canChangeDefault && !isDefault && (
                    <button disabled={!!working} onClick={() => setDefault(id)}>
                      Make default
                    </button>
                  )}
                  {editable && (
                    <button
                      disabled={!!working}
                      onClick={() => {
                        setEditing(editing === id ? null : id);
                        setAdding(false);
                      }}
                    >
                      Edit
                    </button>
                  )}
                  {editable && (
                    <button className="danger" disabled={!!working} onClick={() => remove(id, source?.kind === "stored")}>
                      {removing === id ? "Click again to remove" : "Remove"}
                    </button>
                  )}
                </span>
              </div>
              {(failed || facets.length > 0) && (
                <div className="list-detail muted small">
                  {failed && <span className="warn provider-error">{failed}</span>}
                  {failed && facets.length > 0 && " · "}
                  {facets.join(" · ")}
                </div>
              )}
              {fixed && <div className="muted tiny provider-fixed">{fixed}</div>}
              {note && <div className={noteClass(note)}>{note.text}</div>}
              {editing === id && summary && source && <ProviderEditor provider={summary} source={source} pasteOff={pasteOff(id)} onSave={change(summary, source)} onCancel={() => setEditing(null)} />}
            </div>
          );
        })}
      </div>
    </>
  );
}
