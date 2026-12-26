// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, flush, render, screen } from "./dom";

vi.mock("../src/lib/rpc", () => ({
  rpc: {
    request: vi.fn(),
    notify: vi.fn(),
    onNotification: vi.fn(),
    onServerRequest: vi.fn(),
    onLog: vi.fn(),
    onExit: vi.fn(),
    start: vi.fn(),
    initialize: vi.fn(),
    stop: vi.fn(),
  },
}));
vi.mock("../src/lib/open", () => ({ openExternal: vi.fn() }));
// The Proxies page has its own tests; here it only shows that it was mounted, and with what.
vi.mock("../src/components/ProxiesPage", () => ({
  ProxiesPage: ({ home }: { home: string }) => <div data-testid="proxies-page">{home}</div>,
}));

import { Pages } from "../src/components/Pages";
import { DASHBOARD_SANDBOX } from "../src/lib/hibox";
import type { Catalog, ProviderModels } from "../src/lib/models";
import { openExternal } from "../src/lib/open";
import { rpc } from "../src/lib/rpc";
import type { ListMcpServerStatusResponse } from "../src/protocol/v2/ListMcpServerStatusResponse";
import type { McpServerStatus } from "../src/protocol/v2/McpServerStatus";
import type { ModelProviderListResponse } from "../src/protocol/v2/ModelProviderListResponse";
import type { ModelProviderSummary } from "../src/protocol/v2/ModelProviderSummary";
import type { PluginListResponse } from "../src/protocol/v2/PluginListResponse";
import type { PluginMarketplaceEntry } from "../src/protocol/v2/PluginMarketplaceEntry";
import type { PluginSummary } from "../src/protocol/v2/PluginSummary";
import type { SkillMetadata } from "../src/protocol/v2/SkillMetadata";
import type { SkillsListResponse } from "../src/protocol/v2/SkillsListResponse";

type Props = ComponentProps<typeof Pages>;
type Handler = (params: Record<string, unknown>) => unknown;

const request = vi.mocked(rpc.request);
/** What the server answers, by method. A method without an entry fails the request. */
let routes: Record<string, Handler>;
const calls = (method: string) => request.mock.calls.filter(([m]) => m === method).map(([, params]) => params);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets the answers that are already there reach the page. */
const settle = () => act(flush);

const EMPTY_CATALOG: Catalog = { defaultChoice: { provider: "", model: "" }, providers: [] };

function setup(page: Props["page"], over: Partial<Props> = {}) {
  const props: Props = { page, cwd: "/work/app", home: "/home/me/.hcodex", catalog: EMPTY_CATALOG, onCatalogChanged: vi.fn(), onClose: vi.fn(), ...over };
  const view = render(<Pages {...props} />);
  return { props, view };
}

async function loaded(page: Props["page"], over: Partial<Props> = {}) {
  const s = setup(page, over);
  await settle();
  return s;
}

const body = () => document.querySelector<HTMLElement>(".page-body")!;
const reload = () => fireEvent.click(screen.getByRole("button", { name: "Reload" }));
/** Every row as `[name, badge or null, detail or null]`. */
const rowsOf = (root: ParentNode = document) =>
  Array.from(root.querySelectorAll(".list-row")).map((r) => [
    r.querySelector(".list-name")?.textContent ?? null,
    r.querySelector(".badge")?.textContent ?? null,
    r.querySelector(".list-detail")?.textContent ?? null,
  ]);
const row = (name: string) => {
  const found = Array.from(document.querySelectorAll<HTMLElement>(".list-row")).find((r) => r.querySelector(".list-name")?.textContent === name);
  if (!found) throw new Error(`no row "${name}"`);
  return found;
};
const badge = (name: string) => row(name).querySelector<HTMLElement>(".badge");
const groups = () =>
  Array.from(document.querySelectorAll(".list-group")).map((g) => [g.querySelector(".list-title")?.textContent, rowsOf(g).map(([name]) => name)]);

beforeEach(() => {
  routes = {};
  request.mockImplementation(((method: string, params?: unknown) => {
    const handler = routes[method];
    if (!handler) return Promise.reject(new Error(`unexpected request ${method}`));
    return Promise.resolve(handler((params ?? {}) as Record<string, unknown>));
  }) as typeof rpc.request);
});

describe("Pages: the frame around a page", () => {
  beforeEach(() => {
    routes["skills/list"] = (): SkillsListResponse => ({ data: [] });
    routes["plugin/list"] = (): PluginListResponse => ({ marketplaces: [], marketplaceLoadErrors: [], featuredPluginIds: [] });
    routes["mcpServerStatus/list"] = (): ListMcpServerStatusResponse => ({ data: [], nextCursor: null });
    routes["modelProvider/list"] = (): ModelProviderListResponse => ({ data: [], defaultProviderId: "hibox", canChangeDefault: true });
  });

  it.each([
    ["plugins", "Plugins"],
    ["skills", "Skills"],
    ["mcp", "MCP servers"],
    ["providers", "Providers"],
    ["hibox", "Hibox"],
    ["proxies", "Proxies"],
  ] as const)("titles the %s page %s", async (page, title) => {
    await loaded(page);
    expect(document.querySelector(".chat-title")?.textContent).toBe(title);
  });

  it("goes back to the conversation on Back", async () => {
    const { props } = await loaded("skills");
    const back = screen.getByRole("button", { name: "Back" });
    expect(back.getAttribute("title")).toBe("Back to the conversation");
    fireEvent.click(back);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("does not close on Reload", async () => {
    const { props } = await loaded("skills");
    reload();
    await settle();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("has the app list its providers again on Reload of the Providers page", async () => {
    routes["modelProvider/list"] = () => ({ data: [], defaultProviderId: "", canChangeDefault: true });
    const { props } = await loaded("providers");
    expect(props.onCatalogChanged).not.toHaveBeenCalled();
    reload();
    await settle();
    expect(props.onCatalogChanged).toHaveBeenCalledTimes(1);
  });

  it.each(["plugins", "skills", "mcp", "proxies"] as const)("leaves the app's providers alone on Reload of the %s page", async (page) => {
    const { props } = await loaded(page);
    reload();
    await settle();
    expect(props.onCatalogChanged).not.toHaveBeenCalled();
  });

  it("gives the Hibox page a body without padding, for the frame to fill", async () => {
    await loaded("hibox");
    expect(body().classList.contains("page-frame")).toBe(true);
  });

  it.each(["plugins", "skills", "mcp", "providers", "proxies"] as const)("gives the %s page the padded body", async (page) => {
    await loaded(page);
    expect(body().className).toBe("page-body");
  });

  it("asks only what the open page needs", async () => {
    await loaded("plugins");
    expect(request.mock.calls.map(([method]) => method)).toEqual(["plugin/list"]);
  });

  it("shows the other page, and asks for its data, when the page changes", async () => {
    const { props, view } = await loaded("plugins");
    view.rerender(<Pages {...props} page="mcp" />);
    await settle();
    expect(document.querySelector(".chat-title")?.textContent).toBe("MCP servers");
    expect(body().textContent).toBe("No MCP servers configured.");
    expect(request.mock.calls.map(([method]) => method)).toEqual(["plugin/list", "mcpServerStatus/list"]);
  });

  it("mounts the Proxies page with the hcodex home, and a fresh one on Reload", async () => {
    await loaded("proxies", { home: "/Users/me/.hcodex" });
    const first = screen.getByTestId("proxies-page");
    expect(first.textContent).toBe("/Users/me/.hcodex");
    reload();
    expect(screen.getByTestId("proxies-page")).not.toBe(first);
    expect(request).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- skills

function skill(name: string, over: Partial<SkillMetadata> = {}): SkillMetadata {
  return { name, description: `${name} description`, path: `/skills/${over.scope ?? "user"}/${name}/SKILL.md`, scope: "user", enabled: true, pluginId: null, ...over };
}
const skillsOf = (...lists: SkillMetadata[][]): SkillsListResponse => ({ data: lists.map((skills, i) => ({ cwd: `/work/${i}`, skills, errors: [] })) });

describe("Skills page", () => {
  it("asks for the skills of the session's folder, from the cache", async () => {
    routes["skills/list"] = () => skillsOf([]);
    await loaded("skills", { cwd: "C:\\Users\\Người Dùng\\Dự án" });
    expect(calls("skills/list")).toEqual([{ cwds: ["C:\\Users\\Người Dùng\\Dự án"], forceReload: false }]);
  });

  it("says Loading until the answer is there", async () => {
    const pending = deferred<SkillsListResponse>();
    routes["skills/list"] = () => pending.promise;
    await loaded("skills");
    expect(body().textContent).toBe("Loading…");
    pending.resolve(skillsOf([skill("deploy")]));
    await settle();
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(rowsOf().map(([name]) => name)).toEqual(["deploy"]);
  });

  it("shows why the skills could not be listed", async () => {
    routes["skills/list"] = () => Promise.reject(new Error("skills/list is not supported"));
    await loaded("skills");
    expect(body().textContent).toBe("Error: skills/list is not supported");
    expect(body().querySelector(".error")).not.toBeNull();
  });

  it("says no skills were found when there are none", async () => {
    routes["skills/list"] = () => skillsOf([]);
    await loaded("skills");
    expect(body().textContent).toBe("No skills found for this workspace.");
  });

  it("says no skills were found when the server answers with no folder at all", async () => {
    routes["skills/list"] = (): SkillsListResponse => ({ data: [] });
    await loaded("skills");
    expect(body().textContent).toBe("No skills found for this workspace.");
  });

  it("groups skills by where they come from: repo, user, system, admin, each with its count", async () => {
    routes["skills/list"] = () =>
      skillsOf([
        skill("admin-policy", { scope: "admin" }),
        skill("commit", { scope: "user" }),
        skill("imagegen", { scope: "system" }),
        skill("release", { scope: "repo" }),
        skill("review", { scope: "user" }),
      ]);
    await loaded("skills");
    expect(groups()).toEqual([
      ["repo (1)", ["release"]],
      ["user (2)", ["commit", "review"]],
      ["system (1)", ["imagegen"]],
      ["admin (1)", ["admin-policy"]],
    ]);
  });

  it("leaves out a group that has no skills", async () => {
    routes["skills/list"] = () => skillsOf([skill("imagegen", { scope: "system" })]);
    await loaded("skills");
    expect(groups()).toEqual([["system (1)", ["imagegen"]]]);
  });

  it("orders the skills of a group by name, Vietnamese names included", async () => {
    routes["skills/list"] = () => skillsOf([skill("zip"), skill("đánh-giá"), skill("build"), skill("ánh-xạ"), skill("Deploy")]);
    await loaded("skills");
    const names = ["zip", "đánh-giá", "build", "ánh-xạ", "Deploy"].sort((a, b) => a.localeCompare(b));
    expect(groups()).toEqual([["user (5)", names]]);
    // The accented names are not pushed behind z, as a plain code-point sort would do.
    expect(names.indexOf("ánh-xạ")).toBeLessThan(names.indexOf("zip"));
    expect(names.indexOf("đánh-giá")).toBeLessThan(names.indexOf("zip"));
  });

  it("puts the skills of every folder the server answered for in one list", async () => {
    routes["skills/list"] = () => skillsOf([skill("b-skill", { scope: "repo" })], [skill("a-skill", { scope: "repo" }), skill("commit")]);
    await loaded("skills");
    expect(groups()).toEqual([
      ["repo (2)", ["a-skill", "b-skill"]],
      ["user (1)", ["commit"]],
    ]);
  });

  it("describes a skill by its short description when it has one", async () => {
    routes["skills/list"] = () => skillsOf([skill("deploy", { description: "A long text about deploying.", shortDescription: "Deploy the app" })]);
    await loaded("skills");
    expect(rowsOf()).toEqual([["deploy", null, "Deploy the app"]]);
  });

  it("falls back to the full description", async () => {
    routes["skills/list"] = () => skillsOf([skill("deploy", { description: "Triển khai ứng dụng lên máy chủ" })]);
    await loaded("skills");
    expect(rowsOf()).toEqual([["deploy", null, "Triển khai ứng dụng lên máy chủ"]]);
  });

  it("shows no detail line for a skill without any description", async () => {
    routes["skills/list"] = () => skillsOf([skill("bare", { description: "" })]);
    await loaded("skills");
    expect(row("bare").querySelector(".list-detail")).toBeNull();
  });

  it("badges a disabled skill, in the muted tone, and an enabled one not at all", async () => {
    routes["skills/list"] = () => skillsOf([skill("off-skill", { enabled: false }), skill("on-skill")]);
    await loaded("skills");
    expect(badge("off-skill")?.textContent).toBe("disabled");
    expect(badge("off-skill")?.className).toBe("badge off");
    expect(badge("on-skill")).toBeNull();
  });

  it("shows two skills of the same name from different places as two rows", async () => {
    routes["skills/list"] = () => skillsOf([skill("commit", { scope: "repo" }), skill("commit", { scope: "user" })]);
    await loaded("skills");
    expect(groups()).toEqual([
      ["repo (1)", ["commit"]],
      ["user (1)", ["commit"]],
    ]);
  });

  it("shows a very long skill name whole", async () => {
    const long = `skill-${"rất-dài-".repeat(40)}end`;
    routes["skills/list"] = () => skillsOf([skill(long)]);
    await loaded("skills");
    expect(rowsOf()[0][0]).toBe(long);
  });

  it("asks for the skills again, bypassing the cache, on Reload", async () => {
    routes["skills/list"] = () => skillsOf([skill("deploy")]);
    await loaded("skills");
    reload();
    await settle();
    expect(calls("skills/list")).toEqual([
      { cwds: ["/work/app"], forceReload: false },
      { cwds: ["/work/app"], forceReload: true },
    ]);
  });

  it("keeps bypassing the cache on every later Reload", async () => {
    routes["skills/list"] = () => skillsOf([]);
    await loaded("skills");
    reload();
    await settle();
    reload();
    await settle();
    expect(calls("skills/list").map((p) => (p as { forceReload: boolean }).forceReload)).toEqual([false, true, true]);
  });

  it("says Loading again on Reload, then shows what the server has now", async () => {
    routes["skills/list"] = () => skillsOf([skill("old")]);
    await loaded("skills");
    const pending = deferred<SkillsListResponse>();
    routes["skills/list"] = () => pending.promise;
    reload();
    await settle();
    expect(body().textContent).toBe("Loading…");
    pending.resolve(skillsOf([skill("new")]));
    await settle();
    expect(rowsOf().map(([name]) => name)).toEqual(["new"]);
  });

  it("drops an error on a Reload that works", async () => {
    routes["skills/list"] = () => Promise.reject(new Error("boom"));
    await loaded("skills");
    routes["skills/list"] = () => skillsOf([skill("deploy")]);
    reload();
    await settle();
    expect(body().querySelector(".error")).toBeNull();
    expect(rowsOf().map(([name]) => name)).toEqual(["deploy"]);
  });

  it("ignores the answer to the request a Reload replaced", async () => {
    const first = deferred<SkillsListResponse>();
    routes["skills/list"] = () => first.promise;
    await loaded("skills");
    routes["skills/list"] = () => skillsOf([skill("fresh")]);
    reload();
    await settle();
    first.resolve(skillsOf([skill("stale")]));
    await settle();
    expect(rowsOf().map(([name]) => name)).toEqual(["fresh"]);
  });
});

// ---------------------------------------------------------------- plugins

function plugin(name: string, over: Partial<PluginSummary> = {}): PluginSummary {
  return {
    id: `${name}@market`,
    remotePluginId: null,
    version: null,
    localVersion: null,
    name,
    shareContext: null,
    source: { type: "local", path: `/plugins/${name}` },
    installed: false,
    installedAt: null,
    enabled: false,
    installPolicy: "AVAILABLE",
    installPolicySource: null,
    mustShowInstallationInterstitial: null,
    authPolicy: "ON_USE",
    availability: "AVAILABLE",
    disabledReason: null,
    eligiblePlanTypes: null,
    interface: null,
    keywords: [],
    ...over,
  };
}
/** Only the two fields the page reads; the rest of a plugin's interface is logos and links. */
const pluginFace = (displayName: string | null, shortDescription: string | null) => ({ displayName, shortDescription }) as PluginSummary["interface"];
const market = (name: string, plugins: PluginSummary[], displayName?: string | null): PluginMarketplaceEntry => ({
  name,
  path: null,
  interface: displayName === undefined ? null : { displayName },
  plugins,
});
const pluginsOf = (...marketplaces: PluginMarketplaceEntry[]): PluginListResponse => ({ marketplaces, marketplaceLoadErrors: [], featuredPluginIds: [] });

describe("Skills page: skills the server could not load", () => {
  const broken = (path: string, message: string) => ({ path, message });
  const withErrors = (skills: SkillMetadata[], ...errors: Array<{ path: string; message: string }>): SkillsListResponse => ({
    data: [{ cwd: "/work/0", skills, errors }],
  });

  it("lists them with the file and the reason, next to the skills that did load", async () => {
    routes["skills/list"] = () => withErrors([skill("deploy")], broken("/skills/user/review/SKILL.md", "missing field `description`"));
    await loaded("skills");
    expect(body().textContent).toContain("Could not be loaded (1)");
    expect(body().textContent).toContain("/skills/user/review/SKILL.md");
    expect(body().textContent).toContain("missing field `description`");
    expect(rowsOf().map(([name]) => name)).toContain("deploy");
  });

  it("does not say No skills found when the only skills there are could not be loaded", async () => {
    routes["skills/list"] = () => withErrors([], broken("/skills/user/review/SKILL.md", "invalid YAML"));
    await loaded("skills");
    expect(body().textContent).not.toContain("No skills found");
    expect(body().textContent).not.toContain("Loading");
    expect(body().textContent).toContain("invalid YAML");
  });

  it("collects the failures of every folder asked about", async () => {
    routes["skills/list"] = (): SkillsListResponse => ({
      data: [
        { cwd: "/work/0", skills: [], errors: [broken("/a/SKILL.md", "first")] },
        { cwd: "/work/1", skills: [], errors: [broken("/b/SKILL.md", "second")] },
      ],
    });
    await loaded("skills");
    expect(body().textContent).toContain("Could not be loaded (2)");
    expect(body().textContent).toContain("first");
    expect(body().textContent).toContain("second");
  });

  it("shows no such list when everything loaded", async () => {
    routes["skills/list"] = () => skillsOf([skill("deploy")]);
    await loaded("skills");
    expect(body().textContent).not.toContain("Could not be loaded");
  });
});

describe("Plugins page", () => {
  it("asks for the plugins of the session's folder", async () => {
    routes["plugin/list"] = () => pluginsOf();
    await loaded("plugins", { cwd: "/work/site" });
    expect(calls("plugin/list")).toEqual([{ cwds: ["/work/site"] }]);
  });

  it("says Loading until the answer is there", async () => {
    const pending = deferred<PluginListResponse>();
    routes["plugin/list"] = () => pending.promise;
    await loaded("plugins");
    expect(body().textContent).toBe("Loading…");
    pending.resolve(pluginsOf(market("official", [plugin("github")])));
    await settle();
    expect(rowsOf().map(([name]) => name)).toEqual(["github"]);
  });

  it("shows why the plugins could not be listed", async () => {
    routes["plugin/list"] = () => Promise.reject(new Error("marketplace unreachable"));
    await loaded("plugins");
    expect(body().textContent).toBe("Error: marketplace unreachable");
  });

  it("says no marketplace is configured when there is none", async () => {
    routes["plugin/list"] = () => pluginsOf();
    await loaded("plugins");
    expect(body().textContent).toBe("No plugin marketplaces configured.");
  });

  it("lists each marketplace with its number of plugins, in the server's order", async () => {
    routes["plugin/list"] = () => pluginsOf(market("zeta-market", [plugin("a"), plugin("b")]), market("alpha-market", [plugin("c")]));
    await loaded("plugins");
    expect(groups()).toEqual([
      ["zeta-market (2)", ["a", "b"]],
      ["alpha-market (1)", ["c"]],
    ]);
  });

  it("titles a marketplace by its display name when it has one", async () => {
    routes["plugin/list"] = () => pluginsOf(market("openai-curated", [], "Chợ plugin chính thức"), market("local", [], null));
    await loaded("plugins");
    expect(groups().map(([title]) => title)).toEqual(["Chợ plugin chính thức (0)", "local (0)"]);
  });

  it("says a marketplace is empty rather than showing nothing under it", async () => {
    routes["plugin/list"] = () => pluginsOf(market("empty", []), market("full", [plugin("github")]));
    await loaded("plugins");
    const [empty, full] = Array.from(document.querySelectorAll(".list-group"));
    expect(empty.textContent).toBe("empty (0)No plugins in this marketplace.");
    expect(full.textContent).not.toContain("No plugins in this marketplace.");
  });

  it("puts installed plugins first, then orders by name", async () => {
    routes["plugin/list"] = () =>
      pluginsOf(
        market("official", [
          plugin("zulip"),
          plugin("slack", { installed: true, enabled: true }),
          plugin("asana"),
          plugin("github", { installed: true }),
          plugin("linear", { installed: true, enabled: true }),
        ]),
      );
    await loaded("plugins");
    expect(rowsOf().map(([name]) => name)).toEqual(["github", "linear", "slack", "asana", "zulip"]);
  });

  it("does not reorder the list the server sent", async () => {
    const plugins = [plugin("b"), plugin("a", { installed: true })];
    routes["plugin/list"] = () => pluginsOf(market("official", plugins));
    await loaded("plugins");
    expect(plugins.map((p) => p.name)).toEqual(["b", "a"]);
  });

  it("badges an installed and enabled plugin as enabled, in the ok tone", async () => {
    routes["plugin/list"] = () => pluginsOf(market("official", [plugin("slack", { installed: true, enabled: true })]));
    await loaded("plugins");
    expect(badge("slack")?.textContent).toBe("enabled");
    expect(badge("slack")?.className).toBe("badge ok");
  });

  it("badges an installed plugin that is switched off, in the muted tone", async () => {
    routes["plugin/list"] = () => pluginsOf(market("official", [plugin("slack", { installed: true, enabled: false })]));
    await loaded("plugins");
    expect(badge("slack")?.textContent).toBe("installed, off");
    expect(badge("slack")?.className).toBe("badge off");
  });

  it("badges a plugin that is not installed as available, in the muted tone", async () => {
    routes["plugin/list"] = () => pluginsOf(market("official", [plugin("slack")]));
    await loaded("plugins");
    expect(badge("slack")?.textContent).toBe("available");
    expect(badge("slack")?.className).toBe("badge off");
  });

  it("badges as available a plugin flagged enabled but not installed", async () => {
    routes["plugin/list"] = () => pluginsOf(market("official", [plugin("slack", { installed: false, enabled: true })]));
    await loaded("plugins");
    expect(badge("slack")?.textContent).toBe("available");
    expect(badge("slack")?.className).toBe("badge off");
  });

  it("names a plugin by its display name and describes it by its short description", async () => {
    routes["plugin/list"] = () => pluginsOf(market("official", [plugin("gh", { interface: pluginFace("GitHub", "Làm việc với pull request") })]));
    await loaded("plugins");
    expect(rowsOf()).toEqual([["GitHub", "available", "Làm việc với pull request"]]);
  });

  it("falls back to the plugin's name and its id", async () => {
    routes["plugin/list"] = () =>
      pluginsOf(market("official", [plugin("gh"), plugin("partial", { id: "partial@official", interface: pluginFace(null, null) })]));
    await loaded("plugins");
    expect(rowsOf()).toEqual([
      ["gh", "available", "gh@market"],
      ["partial", "available", "partial@official"],
    ]);
  });

  it("orders by the plugin's name, not by the display name it shows", async () => {
    routes["plugin/list"] = () =>
      pluginsOf(market("official", [plugin("b-plugin", { interface: pluginFace("Alpha", null) }), plugin("a-plugin", { interface: pluginFace("Zeta", null) })]));
    await loaded("plugins");
    expect(rowsOf().map(([name]) => name)).toEqual(["Zeta", "Alpha"]);
  });

  it("asks again on Reload, with the same request", async () => {
    routes["plugin/list"] = () => pluginsOf();
    await loaded("plugins");
    reload();
    await settle();
    expect(calls("plugin/list")).toEqual([{ cwds: ["/work/app"] }, { cwds: ["/work/app"] }]);
  });
});

// ---------------------------------------------------------------- MCP servers

function server(name: string, over: Partial<McpServerStatus> = {}): McpServerStatus {
  return {
    name,
    runtimeStatus: "connected",
    pluginId: null,
    httpOrigin: null,
    serverInfo: null,
    serverCapabilities: null,
    toolListMeta: null,
    tools: {},
    toolsError: null,
    resources: [],
    resourceTemplates: [],
    authStatus: "unsupported",
    ...over,
  };
}
/** `n` tools; the page only counts them. */
const tools = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`tool_${i}`, {}])) as McpServerStatus["tools"];
const serversOf = (data: McpServerStatus[], nextCursor: string | null = null): ListMcpServerStatusResponse => ({ data, nextCursor });

describe("Plugins page: marketplaces the server could not load", () => {
  const failed = (marketplacePath: string, message: string) => ({ marketplacePath, message });

  it("lists them with the path and the reason, next to the marketplaces that did load", async () => {
    routes["plugin/list"] = (): PluginListResponse => ({
      ...pluginsOf(market("team", [])),
      marketplaceLoadErrors: [failed("/home/me/.hcodex/marketplaces/broken", "marketplace.json: expected value at line 3")],
    });
    await loaded("plugins");
    expect(body().textContent).toContain("Marketplaces that could not be loaded (1)");
    expect(body().textContent).toContain("/home/me/.hcodex/marketplaces/broken");
    expect(body().textContent).toContain("marketplace.json: expected value at line 3");
    expect(body().textContent).toContain("team");
  });

  it("does not say No plugin marketplaces configured when one is configured and broken", async () => {
    routes["plugin/list"] = (): PluginListResponse => ({ ...pluginsOf(), marketplaceLoadErrors: [failed("C:\\Users\\Some User\\mk", "not a git repository")] });
    await loaded("plugins");
    expect(body().textContent).not.toContain("No plugin marketplaces configured");
    expect(body().textContent).toContain("not a git repository");
    expect(body().textContent).toContain("C:\\Users\\Some User\\mk");
  });

  it("shows no such list when every marketplace loaded", async () => {
    routes["plugin/list"] = () => pluginsOf(market("team", []));
    await loaded("plugins");
    expect(body().textContent).not.toContain("could not be loaded");
  });

  it("copes with a server that sends no list of failures at all", async () => {
    routes["plugin/list"] = () => ({ marketplaces: [], featuredPluginIds: [] });
    await loaded("plugins");
    expect(body().textContent).toBe("No plugin marketplaces configured.");
  });
});

describe("MCP servers page", () => {
  it("asks for the first hundred servers, from the start", async () => {
    routes["mcpServerStatus/list"] = () => serversOf([]);
    await loaded("mcp");
    expect(calls("mcpServerStatus/list")).toEqual([{ cursor: null, limit: 100 }]);
  });

  it("says Loading until the answer is there", async () => {
    const pending = deferred<ListMcpServerStatusResponse>();
    routes["mcpServerStatus/list"] = () => pending.promise;
    await loaded("mcp");
    expect(body().textContent).toBe("Loading…");
    pending.resolve(serversOf([server("github")]));
    await settle();
    expect(rowsOf().map(([name]) => name)).toEqual(["github"]);
  });

  it("shows why the servers could not be listed", async () => {
    routes["mcpServerStatus/list"] = () => Promise.reject(new Error("no thread"));
    await loaded("mcp");
    expect(body().textContent).toBe("Error: no thread");
  });

  it("says no server is configured when there is none", async () => {
    routes["mcpServerStatus/list"] = () => serversOf([]);
    await loaded("mcp");
    expect(body().textContent).toBe("No MCP servers configured.");
  });

  it("follows the cursor page after page until the server has no more", async () => {
    const pages: Record<string, ListMcpServerStatusResponse> = {
      start: serversOf([server("delta"), server("alpha")], "page-2"),
      "page-2": serversOf([server("charlie")], "page-3"),
      "page-3": serversOf([server("bravo")], null),
    };
    routes["mcpServerStatus/list"] = ({ cursor }) => pages[(cursor as string | null) ?? "start"];
    await loaded("mcp");
    expect(calls("mcpServerStatus/list")).toEqual([
      { cursor: null, limit: 100 },
      { cursor: "page-2", limit: 100 },
      { cursor: "page-3", limit: 100 },
    ]);
    expect(rowsOf().map(([name]) => name)).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(body().textContent).not.toContain("No MCP servers configured.");
  });

  it("keeps saying Loading until the last page is in", async () => {
    const second = deferred<ListMcpServerStatusResponse>();
    routes["mcpServerStatus/list"] = ({ cursor }) => (cursor ? second.promise : serversOf([server("alpha")], "page-2"));
    await loaded("mcp");
    expect(body().textContent).toBe("Loading…");
    second.resolve(serversOf([server("bravo")]));
    await settle();
    expect(rowsOf().map(([name]) => name)).toEqual(["alpha", "bravo"]);
  });

  it("shows the error, and none of the servers, when a later page fails", async () => {
    routes["mcpServerStatus/list"] = ({ cursor }) => (cursor ? Promise.reject(new Error("page 2 failed")) : serversOf([server("alpha")], "page-2"));
    await loaded("mcp");
    expect(body().textContent).toBe("Error: page 2 failed");
    expect(rowsOf()).toEqual([]);
  });

  it("stops at an empty cursor as it does at null", async () => {
    routes["mcpServerStatus/list"] = () => serversOf([server("alpha")], "");
    await loaded("mcp");
    expect(calls("mcpServerStatus/list")).toHaveLength(1);
  });

  it("orders the servers by name", async () => {
    routes["mcpServerStatus/list"] = () => serversOf([server("vercel"), server("Figma"), server("đám-mây"), server("cloudflare")]);
    await loaded("mcp");
    expect(rowsOf().map(([name]) => name)).toEqual(["vercel", "Figma", "đám-mây", "cloudflare"].sort((a, b) => a.localeCompare(b)));
  });

  it.each([
    ["connected", "ok"],
    ["failed", "warn"],
    ["authenticationRequired", "warn"],
    ["notStarted", "off"],
    ["starting", "off"],
    ["cancelled", "off"],
    ["disabled", "off"],
  ] as const)("badges a server that is %s in the %s tone", async (status, tone) => {
    routes["mcpServerStatus/list"] = () => serversOf([server("github", { runtimeStatus: status })]);
    await loaded("mcp");
    expect(badge("github")?.textContent).toBe(status);
    expect(badge("github")?.className).toBe(`badge ${tone}`);
  });

  it("badges a server whose state the runtime does not know as unknown, in the muted tone", async () => {
    routes["mcpServerStatus/list"] = () => serversOf([server("github", { runtimeStatus: null })]);
    await loaded("mcp");
    expect(badge("github")?.textContent).toBe("unknown");
    expect(badge("github")?.className).toBe("badge off");
  });

  it.each([
    [0, "0 tools"],
    [1, "1 tool"],
    [2, "2 tools"],
    [37, "37 tools"],
  ])("counts %i tools as %s", async (n, text) => {
    routes["mcpServerStatus/list"] = () => serversOf([server("github", { tools: tools(n) })]);
    await loaded("mcp");
    expect(rowsOf()).toEqual([["github", "connected", text]]);
  });

  it("shows why the tools could not be listed in place of their count", async () => {
    routes["mcpServerStatus/list"] = () => serversOf([server("github", { runtimeStatus: "failed", toolsError: "handshake timed out", tools: tools(3) })]);
    await loaded("mcp");
    expect(rowsOf()).toEqual([["github", "failed", "handshake timed out"]]);
  });

  it("names the plugin a server comes from", async () => {
    routes["mcpServerStatus/list"] = () => serversOf([server("github", { pluginId: "github@official", tools: tools(2) })]);
    await loaded("mcp");
    expect(rowsOf()).toEqual([["github", "connected", "2 tools · from plugin github@official"]]);
  });

  it("says when a server is not logged in", async () => {
    routes["mcpServerStatus/list"] = () => serversOf([server("figma", { runtimeStatus: "authenticationRequired", authStatus: "notLoggedIn" })]);
    await loaded("mcp");
    expect(rowsOf()).toEqual([["figma", "authenticationRequired", "0 tools · not logged in"]]);
  });

  it.each(["unknown", "unsupported", "bearerToken", "oAuth"] as const)("says nothing about the login of a server whose auth is %s", async (authStatus) => {
    routes["mcpServerStatus/list"] = () => serversOf([server("figma", { authStatus })]);
    await loaded("mcp");
    expect(rowsOf()).toEqual([["figma", "connected", "0 tools"]]);
  });

  it("joins the tool error, the plugin and the login in one line", async () => {
    routes["mcpServerStatus/list"] = () =>
      serversOf([server("figma", { runtimeStatus: "failed", toolsError: "401 Unauthorized", pluginId: "figma@official", authStatus: "notLoggedIn" })]);
    await loaded("mcp");
    expect(rowsOf()).toEqual([["figma", "failed", "401 Unauthorized · from plugin figma@official · not logged in"]]);
  });

  it("shows a server registered by two environments as two rows", async () => {
    routes["mcpServerStatus/list"] = () =>
      serversOf([server("github", { environmentId: "env-a", tools: tools(1) }), server("github", { environmentId: "env-b", tools: tools(2) }), server("github", { environmentId: null })]);
    await loaded("mcp");
    expect(rowsOf().map(([name, , detail]) => [name, detail])).toEqual([
      ["github", "1 tool"],
      ["github", "2 tools"],
      ["github", "0 tools"],
    ]);
  });

  it("asks for every page again on Reload", async () => {
    routes["mcpServerStatus/list"] = ({ cursor }) => (cursor ? serversOf([server("bravo")]) : serversOf([server("alpha")], "page-2"));
    await loaded("mcp");
    reload();
    await settle();
    expect(calls("mcpServerStatus/list")).toEqual([
      { cursor: null, limit: 100 },
      { cursor: "page-2", limit: 100 },
      { cursor: null, limit: 100 },
      { cursor: "page-2", limit: 100 },
    ]);
    expect(rowsOf().map(([name]) => name)).toEqual(["alpha", "bravo"]);
  });
});

// ---------------------------------------------------------------- providers

const models = (id: string, list: string[], error: string | null = null): ProviderModels => ({ id, name: id, models: list, error });
const address = (id: string, baseUrl: string | null): ModelProviderSummary => ({ id, name: id, canEdit: true, baseUrl, settings: { type: "openai" } });
const providersOf = (...data: ModelProviderSummary[]): ModelProviderListResponse => ({ data, defaultProviderId: data[0]?.id ?? "", canChangeDefault: true });
const catalogOf = (...providers: ProviderModels[]): Catalog => ({ defaultChoice: { provider: providers[0]?.id ?? "", model: providers[0]?.models[0] ?? "" }, providers });

describe("Providers page", () => {
  const NOTE = "Providers the model picker can use. A new session starts on the default one.";

  it("asks the server for the providers, and for the config of the session's folder", async () => {
    routes["modelProvider/list"] = () => providersOf();
    await loaded("providers", { cwd: "/work/site" });
    expect(request.mock.calls).toEqual([
      ["modelProvider/list", {}],
      ["config/read", { cwd: "/work/site", excludeOrigins: true }],
    ]);
  });

  it("says what the list is, and offers to add a provider", async () => {
    routes["modelProvider/list"] = () => providersOf();
    await loaded("providers");
    expect(document.querySelector(".page-note")?.textContent).toBe(NOTE);
    expect(screen.getByRole("button", { name: "Add provider" })).not.toBeNull();
  });

  it("shows only that when neither the catalog nor the server has a provider", async () => {
    routes["modelProvider/list"] = () => providersOf();
    await loaded("providers", { catalog: EMPTY_CATALOG });
    expect(body().textContent).toBe(`${NOTE} Add provider`);
  });

  it("lists a provider the server has before the model picker's catalog does", async () => {
    routes["modelProvider/list"] = () => providersOf(address("hibox", "https://hibox.example.dev/v1"));
    await loaded("providers", { catalog: EMPTY_CATALOG });
    expect(rowsOf()).toEqual([["hibox", "default", "https://hibox.example.dev/v1"]]);
  });

  it("lists the providers of the model picker at once, without waiting for the addresses", async () => {
    const pending = deferred<ModelProviderListResponse>();
    routes["modelProvider/list"] = () => pending.promise;
    await loaded("providers", { catalog: catalogOf(models("hibox", ["claude-opus-4", "gpt-5"]), models("ollama", ["qwen3"])) });
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(rowsOf()).toEqual([
      ["hibox", "default", "2 models"],
      ["ollama", null, "1 model"],
    ]);
  });

  it("adds each provider's address once the server has answered", async () => {
    routes["modelProvider/list"] = () => providersOf(address("ollama", "http://localhost:11434/v1"), address("hibox", "https://hibox.example.dev/v1"));
    await loaded("providers", { catalog: catalogOf(models("hibox", ["claude-opus-4", "gpt-5"]), models("ollama", ["qwen3"])) });
    expect(rowsOf()).toEqual([
      ["hibox", "default", "2 models · https://hibox.example.dev/v1"],
      ["ollama", null, "1 model · http://localhost:11434/v1"],
    ]);
  });

  it("shows no address for a provider the server gives none for, or does not list", async () => {
    routes["modelProvider/list"] = () => providersOf(address("hibox", null));
    await loaded("providers", { catalog: catalogOf(models("hibox", ["gpt-5"]), models("local-proxy", ["m1", "m2", "m3"])) });
    expect(rowsOf()).toEqual([
      ["hibox", "default", "1 model"],
      ["local-proxy", null, "3 models"],
    ]);
  });

  it("badges the first provider, the one a new session uses, as default in the ok tone", async () => {
    routes["modelProvider/list"] = () => providersOf();
    await loaded("providers", { catalog: catalogOf(models("openrouter", ["gpt-5"]), models("hibox", ["gpt-5"])) });
    expect(badge("openrouter")?.textContent).toBe("default");
    expect(badge("openrouter")?.className).toBe("badge ok");
    expect(badge("hibox")).toBeNull();
  });

  it("leaves out the openai provider the server always lists, as the model picker does", async () => {
    routes["modelProvider/list"] = () => providersOf(address("hibox", "https://hibox.example.dev/v1"), address("openai", "https://api.openai.com/v1"));
    await loaded("providers", { catalog: catalogOf(models("hibox", ["gpt-5"])) });
    expect(rowsOf().map(([name]) => name)).toEqual(["hibox"]);
  });

  it("lists openai when it is the model picker's default", async () => {
    routes["modelProvider/list"] = () => providersOf(address("openai", "https://api.openai.com/v1"));
    await loaded("providers", { catalog: catalogOf(models("openai", ["gpt-5"])) });
    expect(rowsOf()).toEqual([["openai", "default", "1 model · https://api.openai.com/v1"]]);
  });

  it("shows why a provider's models could not be listed, as a warning, in place of their count", async () => {
    routes["modelProvider/list"] = () => providersOf(address("ollama", "http://localhost:11434/v1"));
    await loaded("providers", { catalog: catalogOf(models("hibox", ["gpt-5"]), models("ollama", [], "Error: timed out")) });
    expect(rowsOf()[1]).toEqual(["ollama", null, "Error: timed out · http://localhost:11434/v1"]);
    expect(row("ollama").querySelector(".list-detail .warn")?.textContent).toBe("Error: timed out");
    expect(row("hibox").querySelector(".warn")).toBeNull();
  });

  it("counts a provider that listed nothing as 0 models", async () => {
    routes["modelProvider/list"] = () => providersOf();
    await loaded("providers", { catalog: catalogOf(models("empty-gw", [])) });
    expect(rowsOf()).toEqual([["empty-gw", "default", "0 models"]]);
  });

  it("shows the error and still lists the providers when the addresses cannot be read", async () => {
    routes["modelProvider/list"] = () => Promise.reject(new Error("method not found"));
    await loaded("providers", { catalog: catalogOf(models("hibox", ["gpt-5"])) });
    expect(body().querySelector(".error")?.textContent).toBe("Error: method not found");
    expect(document.querySelector(".page-note")).not.toBeNull();
    expect(rowsOf()).toEqual([["hibox", "default", "1 model"]]);
  });

  it("asks for the addresses again on Reload", async () => {
    routes["modelProvider/list"] = () => providersOf(address("hibox", "https://old.example.dev/v1"));
    await loaded("providers", { catalog: catalogOf(models("hibox", ["gpt-5"])) });
    routes["modelProvider/list"] = () => providersOf(address("hibox", "https://new.example.dev/v1"));
    reload();
    await settle();
    expect(calls("modelProvider/list")).toEqual([{}, {}]);
    expect(rowsOf()).toEqual([["hibox", "default", "1 model · https://new.example.dev/v1"]]);
  });

  it("follows a catalog that changes while the page is open, without asking the server again", async () => {
    routes["modelProvider/list"] = () => providersOf();
    const { props, view } = await loaded("providers", { catalog: catalogOf(models("hibox", ["gpt-5"])) });
    view.rerender(<Pages {...props} catalog={catalogOf(models("hibox", ["gpt-5", "gpt-5-mini"]), models("ollama", ["qwen3"]))} />);
    expect(rowsOf()).toEqual([
      ["hibox", "default", "2 models"],
      ["ollama", null, "1 model"],
    ]);
    expect(calls("modelProvider/list")).toHaveLength(1);
  });

  /** A provider the user may change, as the server lists it. */
  const gateway = (id: string): ModelProviderSummary => ({ id, name: id, canEdit: true, baseUrl: `https://${id}.example.dev/v1`, settings: { type: "customGateway", auth: { mode: "none" } } });

  it("tells the app that the catalog is out of date after a change", async () => {
    let defaultId = "hibox";
    routes["modelProvider/list"] = () => ({ data: [gateway("hibox"), gateway("ollama")], defaultProviderId: defaultId, canChangeDefault: true });
    routes["config/read"] = () => ({ config: { model_provider: defaultId } });
    routes["modelProvider/default/set"] = ({ providerId }) => ((defaultId = String(providerId)), { status: "ok" });
    routes["model/list"] = () => ({ data: [{ model: "qwen3" }], nextCursor: null });
    const { props } = await loaded("providers", { catalog: catalogOf(models("hibox", ["gpt-5"]), models("ollama", ["qwen3"])) });
    expect(props.onCatalogChanged).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Make default" }));
    await settle();
    expect(calls("modelProvider/default/set")).toEqual([{ providerId: "ollama" }]);
    expect(props.onCatalogChanged).toHaveBeenCalledTimes(1);
    expect(badge("ollama")?.textContent).toBe("default");
  });

  it("stores a pasted key under the hcodex home it was given, a Windows one included", async () => {
    vi.mocked(rpc.start).mockResolvedValue({ codex_bin: "C:\\Users\\Some User\\.hcodex\\bin\\hcodex.exe", codex_home: null, pid: 4242 });
    const listed: ModelProviderSummary[] = [];
    routes["modelProvider/list"] = () => ({ data: listed, defaultProviderId: "openai", canChangeDefault: true });
    routes["config/read"] = () => ({ config: {} });
    routes["modelProvider/config/write"] = () => (listed.push(gateway("gateway")), { provider: listed[0] });
    routes["model/list"] = () => ({ data: [], nextCursor: null });
    for (const method of ["fs/createDirectory", "fs/writeFile", "config/batchWrite"]) routes[method] = () => ({});
    await loaded("providers", { home: "C:\\Users\\Some User\\.hcodex", catalog: catalogOf(models("local-proxy", ["m1"])) });

    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Gateway" } });
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://gateway.example.dev/v1" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "paste" } });
    fireEvent.change(screen.getByLabelText("Key"), { target: { value: "sk-test-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await settle();

    const file = "C:\\Users\\Some User\\.hcodex/provider-credentials/gateway.token";
    expect(calls("fs/createDirectory")).toEqual([{ path: "C:\\Users\\Some User\\.hcodex/provider-credentials", recursive: true }]);
    expect((calls("fs/writeFile") as Array<{ path: string }>).map((p) => p.path)).toEqual([file, file]);
    // Nothing closes the file to others on Windows: there is no shell step, so `command/exec` has no answer here.
    expect(calls("command/exec")).toEqual([]);
    expect((calls("config/batchWrite") as Array<{ edits: Array<{ keyPath: string; value: unknown }> }>)[0].edits.slice(-2)).toEqual([
      { keyPath: 'model_providers."gateway".auth.command', value: "C:\\Users\\Some User\\.hcodex\\bin\\hcodex.exe", mergeStrategy: "replace" },
      { keyPath: 'model_providers."gateway".auth.args', value: ["provider-credential", "gateway"], mergeStrategy: "replace" },
    ]);
    expect(rowsOf().map(([name]) => name)).toEqual(["local-proxy", "gateway"]);
  });
});

// ---------------------------------------------------------------- hibox

describe("Hibox page", () => {
  const URL = "https://hibox.example.dev/";
  const frame = () => document.querySelector<HTMLIFrameElement>("iframe");
  /** What `curl -sIL` prints for a page with these response headers. */
  const headers = (...lines: string[]) => ({ exitCode: 0, stdout: ["HTTP/1.1 200 OK", ...lines, "", ""].join("\r\n"), stderr: "" });

  beforeEach(() => {
    routes["modelProvider/list"] = () => providersOf(address("openrouter", "https://openrouter.ai/api/v1"), address("hibox", "https://hibox.example.dev/v1"));
    routes["command/exec"] = () => headers("Content-Type: text/html");
  });

  it("asks the server for the providers, and nothing else until it knows the address", async () => {
    const pending = deferred<ModelProviderListResponse>();
    routes["modelProvider/list"] = () => pending.promise;
    await loaded("hibox");
    expect(request.mock.calls).toEqual([["modelProvider/list", {}]]);
    expect(body().textContent).toBe("Loading…");
    expect(frame()).toBeNull();
  });

  it("explains how to add the provider when none is named hibox", async () => {
    routes["modelProvider/list"] = () => providersOf(address("openrouter", "https://openrouter.ai/api/v1"));
    await loaded("hibox");
    expect(body().textContent).toBe("No provider named hibox with an http(s) address. Add one on the Providers page.");
    expect(frame()).toBeNull();
    expect(body().querySelector(".error")).toBeNull();
  });

  it("shows the same explanation, and never another provider's site, for a hibox provider without a usable address", async () => {
    for (const baseUrl of [null, "", "not an address", "file:///etc/passwd", "https://user:secret@hibox.example.dev/v1"]) {
      routes["modelProvider/list"] = () => providersOf(address("openrouter", "https://openrouter.ai/api/v1"), address("hibox", baseUrl));
      const { view } = await loaded("hibox");
      expect(body().textContent).toContain("No provider named hibox with an http(s) address.");
      expect(frame()).toBeNull();
      view.unmount();
    }
  });

  it("does not look at the headers of a dashboard it has no address for", async () => {
    routes["modelProvider/list"] = () => providersOf();
    await loaded("hibox");
    expect(calls("command/exec")).toEqual([]);
  });

  it("shows the server's message when the providers cannot be read", async () => {
    routes["modelProvider/list"] = () => Promise.reject(new Error("app-server not connected"));
    await loaded("hibox");
    expect(body().querySelector(".error")?.textContent).toBe("app-server not connected");
    expect(body().textContent).toBe("app-server not connected");
    expect(frame()).toBeNull();
  });

  it("shows a failure that is not an Error as it came", async () => {
    routes["modelProvider/list"] = () => Promise.reject("timed out");
    await loaded("hibox");
    expect(body().querySelector(".error")?.textContent).toBe("timed out");
  });

  it("shows the dashboard at the root of the provider's address, in a frame", async () => {
    await loaded("hibox");
    expect(frame()?.getAttribute("src")).toBe(URL);
    expect(frame()?.getAttribute("title")).toBe("HiBox dashboard");
    expect(frame()?.classList.contains("browser-frame")).toBe(true);
  });

  it("keeps the frame in a sandbox that cannot navigate the app away", async () => {
    await loaded("hibox");
    const sandbox = frame()!.getAttribute("sandbox")!;
    expect(sandbox).toBe(DASHBOARD_SANDBOX);
    expect(sandbox.split(" ")).not.toContain("allow-top-navigation");
    expect(sandbox.split(" ")).not.toContain("allow-top-navigation-by-user-activation");
  });

  it("lets the dashboard copy to the clipboard and sends it no referrer", async () => {
    await loaded("hibox");
    expect(frame()?.getAttribute("allow")).toBe("clipboard-write");
    expect(frame()?.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("shows the address above the frame, with a note that the app stores no key", async () => {
    await loaded("hibox");
    const shown = document.querySelector(".hibox-url")!;
    expect(shown.textContent).toBe(URL);
    expect(shown.getAttribute("title")).toBe("The dashboard signs in by itself and keeps its key; the app stores none.");
  });

  it("keeps the port of a local proxy and drops the API path", async () => {
    routes["modelProvider/list"] = () => providersOf(address("hibox", "http://127.0.0.1:8317/v1"));
    await loaded("hibox");
    expect(frame()?.getAttribute("src")).toBe("http://127.0.0.1:8317/");
    expect(document.querySelector(".hibox-url")?.textContent).toBe("http://127.0.0.1:8317/");
  });

  it("shows a progress bar until the frame has loaded", async () => {
    await loaded("hibox");
    expect(document.querySelector(".hibox-progress")).not.toBeNull();
    fireEvent.load(frame()!);
    expect(document.querySelector(".hibox-progress")).toBeNull();
    expect(frame()).not.toBeNull();
  });

  it("opens the dashboard in the system browser from the button in the bar", async () => {
    await loaded("hibox");
    fireEvent.click(screen.getByRole("button", { name: "Open the dashboard in the system browser" }));
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith(URL);
  });

  it("reads the dashboard's response headers on the server's host, with the address as curl's last argument", async () => {
    await loaded("hibox");
    const sent = calls("command/exec") as Array<{ command: string[]; sandboxPolicy: unknown }>;
    expect(sent).toHaveLength(1);
    expect(sent[0].command[0]).toBe("curl");
    expect(sent[0].command.slice(-2)).toEqual(["--", URL]);
    expect(sent[0].sandboxPolicy).toEqual({ type: "dangerFullAccess" });
  });

  it.each([
    ["X-Frame-Options: DENY"],
    ["x-frame-options: sameorigin"],
    ["Content-Security-Policy: default-src 'self'; frame-ancestors 'none'"],
  ])("says the dashboard cannot be embedded when it answers with %s", async (header) => {
    routes["command/exec"] = () => headers(header);
    await loaded("hibox");
    expect(frame()).toBeNull();
    expect(screen.getByText("This HiBox does not allow its dashboard to be shown inside another app.")).not.toBeNull();
    // The address stays in the bar, and nothing spins for a frame that is not there.
    expect(document.querySelector(".hibox-url")?.textContent).toBe(URL);
    expect(document.querySelector(".hibox-progress")).toBeNull();
  });

  it("offers the system browser instead, from the message and from the bar", async () => {
    routes["command/exec"] = () => headers("X-Frame-Options: DENY");
    await loaded("hibox");
    fireEvent.click(screen.getByRole("button", { name: "Open in the system browser" }));
    fireEvent.click(screen.getByRole("button", { name: "Open the dashboard in the system browser" }));
    expect(vi.mocked(openExternal).mock.calls).toEqual([[URL], [URL]]);
  });

  it("shows the frame while the headers are still being read", async () => {
    const pending = deferred<unknown>();
    routes["command/exec"] = () => pending.promise;
    await loaded("hibox");
    expect(frame()).not.toBeNull();
    pending.resolve(headers("X-Frame-Options: DENY"));
    await settle();
    expect(frame()).toBeNull();
  });

  it("shows the frame when the headers allow embedding", async () => {
    routes["command/exec"] = () => headers("X-Frame-Options: ALLOWALL", "Content-Security-Policy: frame-ancestors *");
    await loaded("hibox");
    expect(frame()).not.toBeNull();
  });

  it("shows the frame when the headers cannot be read: unknown counts as allowed", async () => {
    routes["command/exec"] = () => Promise.reject(new Error("curl: command not found"));
    await loaded("hibox");
    expect(frame()?.getAttribute("src")).toBe(URL);
    expect(body().querySelector(".error")).toBeNull();
  });

  it("asks for the providers again on Reload and loads a fresh frame", async () => {
    await loaded("hibox");
    const first = frame();
    fireEvent.load(first!);
    reload();
    await settle();
    expect(calls("modelProvider/list")).toEqual([{}, {}]);
    expect(frame()).not.toBe(first);
    expect(document.querySelector(".hibox-progress")).not.toBeNull();
  });

  it("follows a provider that was added, on Reload", async () => {
    routes["modelProvider/list"] = () => providersOf();
    await loaded("hibox");
    expect(frame()).toBeNull();
    routes["modelProvider/list"] = () => providersOf(address("hibox", "https://hibox.example.dev/v1"));
    reload();
    await settle();
    expect(frame()?.getAttribute("src")).toBe(URL);
  });

  it("tries the frame again on Reload after a refusal", async () => {
    routes["command/exec"] = () => headers("X-Frame-Options: DENY");
    await loaded("hibox");
    expect(frame()).toBeNull();
    routes["command/exec"] = () => headers("Content-Type: text/html");
    reload();
    await settle();
    expect(frame()).not.toBeNull();
  });
});
