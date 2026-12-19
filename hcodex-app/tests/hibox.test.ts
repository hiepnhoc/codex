import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

import { DASHBOARD_SANDBOX, HIBOX_PROVIDER, dashboardUrl, hiboxDashboard } from "../src/lib/hibox";
import { navPages } from "../src/components/Sidebar";

describe("dashboardUrl", () => {
  it("is the root of the address the provider answers on", () => {
    expect(dashboardUrl("https://hibox.example.dev/v1")).toBe("https://hibox.example.dev/");
    expect(dashboardUrl("https://hibox.example.dev/v1/")).toBe("https://hibox.example.dev/");
    expect(dashboardUrl("https://hibox.example.dev")).toBe("https://hibox.example.dev/");
  });

  it("keeps the port and the scheme of a local proxy", () => {
    expect(dashboardUrl("http://127.0.0.1:8317/v1")).toBe("http://127.0.0.1:8317/");
    expect(dashboardUrl(" http://localhost:8317/v1 ")).toBe("http://localhost:8317/");
  });

  it("drops the path, the query and the fragment", () => {
    expect(dashboardUrl("https://gw.example.dev/team/a/v1?key=abc#x")).toBe("https://gw.example.dev/");
  });

  it("has nothing to show without an http(s) address", () => {
    expect(dashboardUrl(null)).toBeNull();
    expect(dashboardUrl(undefined)).toBeNull();
    expect(dashboardUrl("")).toBeNull();
    expect(dashboardUrl("not an address")).toBeNull();
    expect(dashboardUrl("file:///etc/passwd")).toBeNull();
    expect(dashboardUrl("javascript:alert(1)")).toBeNull();
    expect(dashboardUrl("ws://hibox.example.dev/v1")).toBeNull();
  });

  it("refuses an address that carries credentials", () => {
    expect(dashboardUrl("https://user:secret@hibox.example.dev/v1")).toBeNull();
    expect(dashboardUrl("https://token@hibox.example.dev/v1")).toBeNull();
  });
});

describe("hiboxDashboard", () => {
  const providers = [
    { id: "openrouter", baseUrl: "https://openrouter.ai/api/v1" },
    { id: HIBOX_PROVIDER, baseUrl: "https://hibox.example.dev/v1" },
  ];

  it("is the dashboard of the provider named hibox, wherever it is in the list", () => {
    expect(hiboxDashboard(providers)).toBe("https://hibox.example.dev/");
    expect(hiboxDashboard([...providers].reverse())).toBe("https://hibox.example.dev/");
  });

  it("never falls back to another provider", () => {
    expect(hiboxDashboard([providers[0]])).toBeNull();
    expect(hiboxDashboard([{ id: "Hibox", baseUrl: "https://other.example.dev/v1" }])).toBeNull();
    expect(hiboxDashboard([])).toBeNull();
    expect(hiboxDashboard(null)).toBeNull();
  });

  it("is null when the provider has no usable address", () => {
    expect(hiboxDashboard([{ id: HIBOX_PROVIDER, baseUrl: null }])).toBeNull();
    expect(hiboxDashboard([{ id: HIBOX_PROVIDER }])).toBeNull();
    expect(hiboxDashboard([{ id: HIBOX_PROVIDER, baseUrl: "ftp://hibox.example.dev" }])).toBeNull();
  });
});

describe("the dashboard frame", () => {
  const allowed = DASHBOARD_SANDBOX.split(" ");

  it("may run its scripts and keep its own sign-in", () => {
    expect(allowed).toEqual(expect.arrayContaining(["allow-scripts", "allow-same-origin", "allow-forms"]));
  });

  it("may not navigate the app away or lock the pointer", () => {
    for (const token of ["allow-top-navigation", "allow-top-navigation-by-user-activation", "allow-pointer-lock", "allow-popups-to-escape-sandbox"]) {
      expect(allowed).not.toContain(token);
    }
  });
});

describe("navPages", () => {
  it("lists Hibox on every platform", () => {
    expect(navPages(true)).toContain("hibox");
    expect(navPages(false)).toContain("hibox");
  });

  it("leaves the launchd Proxies page out on Windows only", () => {
    expect(navPages(true)).not.toContain("proxies");
    expect(navPages(false)).toContain("proxies");
    expect(navPages(false)).toEqual(["plugins", "skills", "mcp", "providers", "hibox", "proxies"]);
  });
});
