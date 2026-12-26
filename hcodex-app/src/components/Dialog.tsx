import { useEffect, useRef, type KeyboardEvent } from "react";
import { useDialog, type OpenDialog } from "../lib/dialog";

/** Where `askUser` puts its questions. The app draws it once, above everything else. */
export function DialogHost() {
  const dialog = useDialog();
  return dialog && <Dialog key={dialog.id} dialog={dialog} />;
}

function Dialog({ dialog }: { dialog: OpenDialog }) {
  const box = useRef<HTMLDivElement>(null);
  // Cancel gets the keyboard: Enter on a question nobody has read yet changes nothing. What had
  // it before gets it back.
  useEffect(() => {
    const before = document.activeElement;
    box.current?.querySelector<HTMLButtonElement>("button.cancel")?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    // The shortcuts of the app belong to what is behind the question.
    e.stopPropagation();
    if (e.key === "Escape") {
      dialog.answer(null);
      return;
    }
    if (e.key !== "Tab") return;
    // Tab goes round the buttons and does not leave them.
    const buttons = Array.from(box.current!.querySelectorAll("button"));
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    e.preventDefault();
    buttons[(at + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
  };

  return (
    <div className="dialog-back" onKeyDown={onKeyDown}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dialog-title" aria-describedby="dialog-text" ref={box}>
        <div className="dialog-title" id="dialog-title">
          {dialog.title}
        </div>
        <div className="dialog-text" id="dialog-text">
          {dialog.text}
        </div>
        <div className="row dialog-row">
          <button className="cancel" onClick={() => dialog.answer(null)}>
            Cancel
          </button>
          {dialog.choices.map((c) => (
            <button key={c.id} className={c.tone} onClick={() => dialog.answer(c.id)}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
