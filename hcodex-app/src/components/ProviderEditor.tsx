import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { isEndpoint, isEnvName, type KeyChoice, type KeySource, type ProviderDraft } from "../lib/providers";
import type { ModelProviderSummary } from "../protocol/v2/ModelProviderSummary";

type Mode = "none" | "env" | "paste";

type Props = {
  /** The provider being changed, and how it gets its key today. Neither when adding one. */
  provider?: ModelProviderSummary;
  source?: KeySource;
  /** Why a first key cannot be pasted here, when it cannot. */
  pasteOff: string | null;
  /** Rejects with the reason when nothing was saved; the form then stays open. */
  onSave: (draft: ProviderDraft) => Promise<void>;
  onCancel: () => void;
};

function Field({ id, label, help, children }: { id: string; label: string; help?: string; children: ReactNode }) {
  return (
    <div className="setting">
      <div className="setting-text">
        <label htmlFor={id}>{label}</label>
        {help && (
          <span id={`${id}-help`} className="tiny muted">
            {help}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

/** The form that adds a provider or changes one: its name, its address and where its key comes from. */
export function ProviderEditor({ provider, source, pasteOff, onSave, onCancel }: Props) {
  const uid = useId();
  const adding = !provider;
  const external = source?.kind === "external";
  const stored = source?.kind === "stored";
  const [name, setName] = useState(provider?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [mode, setMode] = useState<Mode>(source?.kind === "env" ? "env" : stored ? "paste" : "none");
  const [envName, setEnvName] = useState(source?.kind === "env" ? source.name : "");
  // The key itself stays in its field and is read once, on save: it is never in this component's state.
  const keyField = useRef<HTMLInputElement>(null);
  const [hasKey, setHasKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const cleanName = name.trim();
  const cleanUrl = baseUrl.trim();
  const cleanEnv = envName.trim();
  // An address the server would not show comes as none; leaving the field empty leaves it alone.
  const urlKept = !adding && cleanUrl === (provider.baseUrl ?? "");
  const urlOk = urlKept || isEndpoint(cleanUrl);
  const envOk = isEnvName(cleanEnv);
  const nameInvalid = !cleanName && (!adding || name !== "");
  const urlInvalid = !urlOk && (!adding || cleanUrl !== "");
  const envInvalid = mode === "env" && cleanEnv !== "" && !envOk;
  // A provider that has a stored key may always get another one; only a first key needs the program path.
  const pasteClosed = !!pasteOff && !stored;

  const keyOk = external || mode === "none" || (mode === "env" && envOk) || (mode === "paste" && !pasteClosed && (hasKey || stored));
  const keyChanged =
    !external && (mode === "paste" ? hasKey || !stored : mode === "env" ? !(source?.kind === "env" && source.name === cleanEnv) : !!source && source.kind !== "none");
  const dirty = adding || cleanName !== provider.name || !urlKept || keyChanged;
  const canSave = !!cleanName && urlOk && keyOk && dirty && !saving;

  const problem = urlInvalid
    ? "An http(s) address, with no key, query or fragment in it."
    : envInvalid
      ? "A variable's name: letters, digits and _, not starting with a digit."
      : nameInvalid
        ? "A provider needs a name."
        : "";

  const keyChoice = (): KeyChoice => {
    if (external) return { kind: "keep" };
    if (mode === "none") return { kind: "none" };
    if (mode === "env") return { kind: "env", name: cleanEnv };
    const key = keyField.current?.value ?? "";
    return key.trim() ? { kind: "paste", key } : { kind: "keep" };
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    const draft: ProviderDraft = { name: cleanName, baseUrl: cleanUrl, key: keyChoice() };
    setSaving(true);
    setError("");
    try {
      await onSave(draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const status = !source ? "How hcodex gets the key for this provider." : source.kind === "env" ? `Reads $${source.name}.` : stored ? "A key is stored." : "No key.";

  return (
    <form className="provider-editor settings" onSubmit={submit} noValidate>
      <fieldset className="setting-group" disabled={saving}>
        <legend className="tiny muted">{adding ? "New provider" : `Edit ${provider.id}`}</legend>
        <Field id={`${uid}-name`} label="Name" help={adding ? "The model picker shows the id hcodex makes from it." : undefined}>
          <input
            id={`${uid}-name`}
            value={name}
            className={nameInvalid ? "invalid" : ""}
            aria-invalid={nameInvalid}
            aria-describedby={adding ? `${uid}-name-help` : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field id={`${uid}-url`} label="Base URL" help="Where its API is, such as https://api.example.com/v1">
          <input
            id={`${uid}-url`}
            className={urlInvalid ? "mono invalid" : "mono"}
            value={baseUrl}
            aria-invalid={urlInvalid}
            aria-describedby={`${uid}-url-help`}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </Field>

        {external ? (
          <div className="setting">
            <div className="setting-text">
              <span>API key</span>
              <span className="tiny muted">Signs in its own way, set outside this app. That is left as it is.</span>
            </div>
          </div>
        ) : (
          <>
            <Field id={`${uid}-mode`} label="API key" help={status}>
              <select
                id={`${uid}-mode`}
                value={mode}
                aria-describedby={`${uid}-mode-help`}
                onChange={(e) => {
                  setMode(e.target.value as Mode);
                  setHasKey(false);
                }}
              >
                <option value="none">No key</option>
                <option value="env">Environment variable</option>
                <option value="paste" disabled={pasteClosed}>
                  {stored ? "Stored key" : "Paste a key"}
                </option>
              </select>
            </Field>
            {mode === "env" && (
              <Field id={`${uid}-env`} label="Variable name" help="Its name, not the key. hcodex reads the key from it when it starts.">
                <input
                  id={`${uid}-env`}
                  className={envInvalid ? "mono invalid" : "mono"}
                  value={envName}
                  aria-invalid={envInvalid}
                  aria-describedby={`${uid}-env-help`}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setEnvName(e.target.value)}
                />
              </Field>
            )}
            {mode === "paste" && (
              <Field id={`${uid}-key`} label="Key" help="Kept in a file only your account can read, not in config.toml. It is not shown again.">
                <input
                  id={`${uid}-key`}
                  ref={keyField}
                  type="password"
                  className="mono"
                  placeholder={stored ? "Leave empty to keep the stored key" : undefined}
                  aria-describedby={`${uid}-key-help`}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setHasKey(e.target.value.trim() !== "")}
                />
              </Field>
            )}
            {pasteClosed && <div className="muted tiny provider-hint">{pasteOff}</div>}
          </>
        )}
      </fieldset>

      {error && <div className="error small">{error}</div>}

      <div className="settings-foot small">
        {problem && <span className="minus">{problem}</span>}
        <span className="grow" />
        <button type="button" disabled={saving} onClick={onCancel}>
          Discard
        </button>
        <button type="submit" className="primary" disabled={!canSave}>
          {saving ? "Saving…" : adding ? "Add" : "Save"}
        </button>
      </div>
    </form>
  );
}
