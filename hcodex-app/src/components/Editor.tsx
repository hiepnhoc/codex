import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import MonacoEditor, { type OnMount } from "@monaco-editor/react";
import "../lib/monaco";
import { basename, languageFor } from "../lib/fs";
import { isDirty, patchFile, saveFile, type OpenFile } from "../lib/openFiles";
import { isWindows } from "../lib/platform";
import { monacoTheme, useColorScheme } from "../lib/theme";
import { Icon } from "./Icon";

export { useReloadOnChange, type OpenFile } from "../lib/openFiles";

type SetFiles = Dispatch<SetStateAction<OpenFile[]>>;
type MonacoInstance = Parameters<OnMount>[0];

/** The newest line that was gone to. The editor comes and goes with its tab; the place does not. */
let revealed = 0;

type Props = {
  /** Workspace folder; the path bar shows the path relative to it. */
  root: string;
  file: OpenFile;
  setFiles: SetFiles;
};

/** One open file: its path, then the editor. ⌘S saves. */
export function Editor({ root, file, setFiles }: Props) {
  const scheme = useColorScheme();
  const fileRef = useRef(file);
  fileRef.current = file;
  // The outcome of the last save, by file: this editor shows one file after the other.
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const status = statuses[file.path] ?? "";
  const [copied, setCopied] = useState(false);

  /** Takes a "Saved" away after a moment. Stopped by the file's next save, so it never clears that one's outcome. */
  const fades = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const running = fades.current;
    return () => running.forEach((timer) => clearTimeout(timer));
  }, []);

  const save = useCallback(async () => {
    const saving = fileRef.current;
    const { path } = saving;
    if (!isDirty(saving) || saving.readOnly) return;
    const say = (text: string) => {
      clearTimeout(fades.current.get(path));
      setStatuses((all) => ({ ...all, [path]: text }));
    };
    clearTimeout(fades.current.get(path));
    try {
      const patch = await saveFile(saving);
      if (!patch) {
        say("Not saved");
        return;
      }
      setFiles((now) => patchFile(now, path, patch));
      say("Saved");
      fades.current.set(path, setTimeout(() => setStatuses((all) => ({ ...all, [path]: "" })), 1500));
    } catch (e) {
      say(`Save failed: ${e}`);
    }
  }, [setFiles]);

  // A link to a line, or a second one to another line of the same file.
  const editorRef = useRef<MonacoInstance | null>(null);
  const reveal = useCallback(() => {
    const to = fileRef.current.reveal;
    const editor = editorRef.current;
    if (!editor || !to || to.seq <= revealed) return;
    revealed = to.seq;
    editor.revealLineInCenter(to.line);
    editor.setPosition({ lineNumber: to.line, column: 1 });
    editor.focus();
  }, []);
  // After the child's own effects, so the editor already shows this file.
  useEffect(reveal, [reveal, file.path, file.reveal]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Caps Lock makes the key arrive as "S".
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  const relative = file.path.startsWith(root + "/") ? file.path.slice(root.length + 1) : file.path;
  const crumbs = relative.split("/").filter(Boolean);
  const dirty = isDirty(file);

  const copyPath = () => {
    navigator.clipboard?.writeText(relative).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => {},
    );
  };

  return (
    <div className="editor">
      <div className="crumbs">
        {/* Too long for the bar: the folders at the start are cut, the file name stays. */}
        <div className="crumbs-path" title={file.path}>
          <bdi>
            {crumbs.map((part, i) => (
              <span key={i} className={i === crumbs.length - 1 ? "last" : ""}>
                {i > 0 && <span className="sep">/</span>}
                {part}
              </span>
            ))}
          </bdi>
        </div>
        <span className="tiny muted">{status || (file.readOnly ? "Read-only" : dirty ? `Unsaved · ${isWindows ? "Ctrl+S" : "⌘S"}` : "")}</span>
        <button className="icon-btn" onClick={copyPath} title="Copy the path" aria-label={`Copy the path of ${basename(file.path)}`}>
          <Icon name={copied ? "check" : "copy"} size={13} />
        </button>
      </div>
      {(file.readOnly || file.stale) && (
        <div className="editor-bar small" role="status">
          {file.readOnly ?? "This file changed on disk while it had unsaved edits here. Saving asks which of the two to keep."}
        </div>
      )}
      <div className="editor-body">
        <MonacoEditor
          theme={monacoTheme(scheme)}
          path={file.path}
          language={languageFor(file.path)}
          value={file.content}
          onChange={(v) => setFiles((now) => now.map((f) => (f.path === file.path ? { ...f, content: v ?? "" } : f)))}
          onMount={(editor) => {
            editorRef.current = editor;
            reveal();
          }}
          options={{ fontSize: 13, minimap: { enabled: false }, automaticLayout: true, scrollBeyondLastLine: false, ...(file.readOnly ? { readOnly: true } : {}) }}
        />
      </div>
    </div>
  );
}
