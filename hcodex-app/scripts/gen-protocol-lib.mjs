// The swap behind gen-protocol. New types are written beside the old ones and take their place
// only once the binary has written them all, so a run that fails (no hcodex on this machine, a
// binary that crashes) leaves the types that were there, and the build after it still has them.
import fs from "node:fs";
import path from "node:path";

/**
 * Brings `out` up to date with the binary that `stamp` describes.
 *
 * `generate(dir)` writes the types into the empty folder `dir`, or throws. `next` is where they
 * are written first; it must be on the same disk as `out`.
 *
 * Returns "fresh" when `out` already matches the stamp, "generated" when it was replaced, and
 * "kept" when generating failed and the older types were left in place. Throws the reason when
 * generating failed and there are no older types to go on with.
 */
export function refreshProtocol({ out, next, stamp, force, generate }) {
  const stampFile = path.join(out, ".hcodex-stamp");
  const have = fs.existsSync(path.join(out, "v2"));
  if (!force && stamp && have && fs.existsSync(stampFile) && fs.readFileSync(stampFile, "utf8") === stamp) return "fresh";

  fs.rmSync(next, { recursive: true, force: true });
  try {
    generate(next);
    if (!fs.existsSync(path.join(next, "v2"))) throw new Error("it wrote no v2 types");
  } catch (e) {
    fs.rmSync(next, { recursive: true, force: true });
    if (!have) throw e;
    return "kept";
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.renameSync(next, out);
  if (stamp) fs.writeFileSync(stampFile, stamp);
  return "generated";
}
