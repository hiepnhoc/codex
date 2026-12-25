// Generate src/protocol (TypeScript types of the app-server protocol) from the installed
// hcodex binary. The types are not committed: they always match the binary the app talks to.
// Skipped when the binary has not changed since the last run. When the binary cannot be run,
// types from an earlier run are kept (with a warning); only a checkout that has none stops here.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refreshProtocol } from "./gen-protocol-lib.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, "src", "protocol");
// Outside src, so that neither the dev server nor tsc ever sees half-written types.
const next = path.join(root, "node_modules", ".hcodex-protocol-next");
const exe = process.platform === "win32" ? "hcodex.exe" : "hcodex";

function findBinary() {
  const candidates = [
    process.env.CODEX_BIN,
    path.join(os.homedir(), ".hcodex", "bin", exe),
    path.join(os.homedir(), ".cargo", "bin", exe),
    path.join(root, "..", "codex-rs", "target", "release", exe),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? "hcodex";
}

const bin = findBinary();
let stamp = bin;
try {
  const real = fs.realpathSync(bin);
  const st = fs.statSync(real);
  stamp = `${real}|${st.size}|${st.mtimeMs}`;
} catch {
  // Not a path we can stat (resolved through PATH): regenerate every time.
  stamp = "";
}

const how = `Install hcodex (see HCODEX.md) or set CODEX_BIN to the binary.`;
let result;
try {
  result = refreshProtocol({
    out,
    next,
    stamp,
    force: process.argv.includes("--force"),
    generate: (dir) => {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      execFileSync(bin, ["app-server", "generate-ts", "--out", dir], { stdio: ["ignore", "inherit", "inherit"] });
    },
  });
} catch {
  console.error(`\ngen-protocol: could not run \`${bin} app-server generate-ts\`, and there are no types from an earlier run.`);
  console.error(`${how}\n`);
  process.exit(1);
}
if (result === "kept") {
  console.warn(`\ngen-protocol: could not run \`${bin} app-server generate-ts\`.`);
  console.warn(`Going on with the types of an earlier run: they may not match the hcodex the app will talk to. ${how}\n`);
} else if (result === "generated") {
  console.log(`gen-protocol: ${fs.readdirSync(path.join(out, "v2")).length} v2 types from ${bin}`);
}
