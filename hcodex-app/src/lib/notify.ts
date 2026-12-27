/** The system's notification for a session that finished, failed or asks: its words. */
import type { SessionEvent } from "./store";

export type Notification = {
  /** The session a click opens; null when the app does not know which one asks. */
  threadId: string | null;
  title: string;
  body: string;
};

const WHAT: Record<SessionEvent["kind"], string> = { finished: "Finished", failed: "Failed", question: "Needs your answer" };

/** By whole characters: half of a pair is shown as a box. */
function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

export function wording(e: SessionEvent): Notification {
  return { threadId: e.threadId, title: cut(`${WHAT[e.kind]}: ${e.title || "Untitled session"}`, 80), body: cut(e.detail, 160) };
}
