/** When files of the workspace may have changed because an agent did something. */
import { rpc } from "./rpc";
import type { ItemCompletedNotification } from "../protocol/v2/ItemCompletedNotification";
import type { ThreadItem } from "../protocol/v2/ThreadItem";

/** Whether a step can have changed a file. A command the server knows only to read has not. */
export function mayChangeFiles(item: ThreadItem): boolean {
  if (item.type === "fileChange") return true;
  if (item.type !== "commandExecution") return false;
  const actions = item.commandActions ?? [];
  return actions.length === 0 || actions.some((a) => a.type === "unknown");
}

/**
 * Calls `cb` after a step that may have changed files, and when a turn ends. The server's file
 * watches see one folder each, not what is below it, so they miss most of what an agent
 * writes; its own steps do not. Returns what stops it.
 */
export function onWorkDone(cb: () => void): () => void {
  const offs = [
    rpc.onNotification("item/completed", (p) => {
      if (mayChangeFiles((p as ItemCompletedNotification).item)) cb();
    }),
    rpc.onNotification("turn/completed", () => cb()),
  ];
  return () => offs.forEach((off) => off());
}
