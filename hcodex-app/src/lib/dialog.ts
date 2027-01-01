/**
 * Questions of the app itself, asked in the page. The webview's own `confirm` is not dependable:
 * macOS shows none unless the shell provides it. `components/Dialog.tsx` draws them.
 */
import { useSyncExternalStore } from "react";

export type Choice = { id: string; label: string; tone?: "primary" | "danger" };

/** `choices` leaves out Cancel, which every question has. */
export type DialogQuestion = { title: string; text: string; choices: Choice[] };

export type OpenDialog = DialogQuestion & { id: number; answer: (choice: string | null) => void };

// Several can be asked at once (a save that found a conflict, then the window being closed).
// They are shown one after the other.
let waiting: OpenDialog[] = [];
let asked = 0;
const listeners = new Set<() => void>();

function set(next: OpenDialog[]) {
  waiting = next;
  listeners.forEach((l) => l());
}

/** Asks the user; the answer is the id of the choice, or null for Cancel. */
export function askUser(question: DialogQuestion): Promise<string | null> {
  return new Promise((resolve) => {
    const dialog: OpenDialog = {
      ...question,
      id: ++asked,
      answer: (choice) => {
        set(waiting.filter((d) => d !== dialog));
        resolve(choice);
      },
    };
    set([...waiting, dialog]);
  });
}

/** Whether a question is on screen: what is behind it takes no shortcut until it is answered. */
export function dialogOpen(): boolean {
  return waiting.length > 0;
}

/** The question on screen, or null. */
export function useDialog(): OpenDialog | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => waiting[0] ?? null,
  );
}
