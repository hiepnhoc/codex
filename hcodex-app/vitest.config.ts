import { defineConfig } from "vitest/config";

// Unit tests of the app (`pnpm test`): no browser, no app-server, no network.
// `*.test.ts` are the pure functions, in node. `*.test.tsx` need a DOM: each of those files
// asks for jsdom with a `// @vitest-environment jsdom` line and imports `tests/dom.ts`, which
// unmounts what a test rendered. A component's file is `<Component>.ui.test.tsx`: on a file
// system that ignores case, `Sessions.test.tsx` next to `sessions.test.ts` would be type-checked
// as one file.
// Kept apart from vite.config.ts, which is the dev server's and reads the Tauri environment.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    // One process per file: a time zone set through `env` only takes effect in a process's
    // main thread, and the day buckets of the session list are local-time arithmetic.
    pool: "forks",
    env: { TZ: "Asia/Ho_Chi_Minh" },
    // What a test replaced (`navigator`, `localStorage`, a mocked call) never leaks into the next.
    unstubGlobals: true,
    mockReset: true,
    restoreMocks: true,
  },
});
