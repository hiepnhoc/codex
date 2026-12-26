/**
 * What the tabs of the workspace pane keep while they are out of sight. A tab is drawn only
 * while it is in front, so what the user did in it lives here, in the pane around it.
 */
import { useState, type Dispatch, type SetStateAction } from "react";

export type Memory<T> = [T, Dispatch<SetStateAction<T>>];

/** The Files tab: what is searched for and which folders are open. */
export type TreeMemory = { root: string; query: string; open: string[] };

const freshTree = (root: string, query = ""): TreeMemory => ({ root, query, open: [root] });

/** Another workspace starts with its own folders shut; what is searched for is searched for there. */
export function useTreeMemory(root: string): Memory<TreeMemory> {
  const [memory, setMemory] = useState(() => freshTree(root));
  if (memory.root === root) return [memory, setMemory];
  const fresh = freshTree(root, memory.query);
  setMemory(fresh);
  return [fresh, setMemory];
}

/** Mail the user sent to an agent. The server does not echo it, so the app keeps it itself. */
export type Mail = { text: string; at: number; working: boolean };

/** The Agents tab, by agent: what is typed and not sent, and the mail that is. */
export type AgentNotes = { drafts: Record<string, string>; mail: Record<string, Mail[]> };

export const useAgentNotes = (): Memory<AgentNotes> => useState<AgentNotes>({ drafts: {}, mail: {} });
