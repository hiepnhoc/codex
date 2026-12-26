/** Which file a link in an answer names. Pure functions; `components/Markdown.tsx` draws them. */
import { isAbsolute } from "./fs";

export type FileLink = { path: string; line: number | null };

// `a.ts:12`, `a.ts:12:5`, `a.ts:12-20`, and the way code hosts write it: `a.ts#L12`, `a.ts#L12-L20`.
const LINE = /(?::(\d+)(?::\d+)?(?:-\d+(?::\d+)?)?|#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/;

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    // A `%` that stands for itself.
    return text;
  }
};

/** A relative path without its `.` and `..`; null when it leads out of the folder it starts in. */
function inside(path: string): string | null {
  const parts: string[] = [];
  for (const part of path.split(/[\\/]+/)) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (!parts.pop()) return null;
  }
  return parts.join("/") || null;
}

/**
 * The file a link names, with the line when it has one: an absolute path, or one relative to
 * the workspace and inside it. Null for anything else (`mailto:`, `#section`, `file://`,
 * `../outside`): the app has nothing to do with it, and the caller shows plain text.
 */
export function fileLink(target: string): FileLink | null {
  const at = LINE.exec(target);
  const line = at ? Number(at[1] ?? at[2]) : null;
  // `guide.md#install` names a place in the file by a heading, which the editor cannot find.
  const bare = (at ? target.slice(0, at.index) : target).replace(/^(.+\.\w+)#[^\\/]*$/, "$1");
  const path = decoded(bare);
  if (!path || path.startsWith("//") || /^[#?~]/.test(path)) return null;
  if (isAbsolute(path)) return { path, line };
  // What is left with a colon after its first word is another kind of address.
  if (/^[A-Za-z][\w+.-]*:/.test(path)) return null;
  const relative = inside(path);
  return relative ? { path: relative, line } : null;
}
