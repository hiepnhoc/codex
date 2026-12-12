import { defineConfig } from "vitest/config";

// Unit tests of the app's pure functions (`pnpm test`): no browser, no app-server, no network.
// Kept apart from vite.config.ts, which is the dev server's and reads the Tauri environment.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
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
