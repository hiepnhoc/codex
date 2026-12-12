import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

import { choiceKey, loadCatalog, parseChoice } from "../src/lib/models";
import { rpc } from "../src/lib/rpc";

const request = vi.mocked(rpc.request);

describe("choiceKey / parseChoice", () => {
  it("gives back the provider and the model a key was made from", () => {
    for (const choice of [
      { provider: "hibox", model: "gpt-5.2-codex" },
      { provider: "open-router", model: "anthropic/claude:beta" },
      { provider: "local proxy", model: "llama 3.1 (8b)" },
    ]) {
      expect(parseChoice(choiceKey(choice))).toEqual(choice);
    }
  });

  it("gives back an empty model", () => {
    expect(parseChoice(choiceKey({ provider: "hibox", model: "" }))).toEqual({ provider: "hibox", model: "" });
  });

  it("makes different keys for the same model on two providers", () => {
    expect(choiceKey({ provider: "a", model: "m" })).not.toBe(choiceKey({ provider: "b", model: "m" }));
    // The separator is not a character of a name: "a" + "b/c" and "a/b" + "c" stay apart.
    expect(choiceKey({ provider: "a", model: "b/c" })).not.toBe(choiceKey({ provider: "a/b", model: "c" }));
  });

  it("reads a key without a model part as that provider with no model", () => {
    expect(parseChoice("hibox")).toEqual({ provider: "hibox", model: "" });
  });
});

type Reply = unknown | Error | "never";

/** An app-server that answers each method from a table; `model/list` is keyed by provider. */
function server(replies: { config?: Record<string, unknown>; defaultModels?: Reply; providers?: Reply; models?: Record<string, Reply> }) {
  const answer = (reply: Reply) => {
    if (reply === "never") return new Promise(() => {});
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  };
  const list = (names: string[]) => ({ data: names.map((model) => ({ model })) });
  request.mockImplementation((method: string, params?: unknown) => {
    const provider = (params as { modelProvider?: string } | undefined)?.modelProvider;
    if (method === "config/read") return answer({ config: replies.config ?? {} });
    if (method === "modelProvider/list") return answer(replies.providers instanceof Error ? replies.providers : { data: replies.providers ?? [] });
    if (method === "model/list") {
      const reply = provider ? replies.models?.[provider] : replies.defaultModels;
      return answer(Array.isArray(reply) ? list(reply as string[]) : (reply ?? list([])));
    }
    return answer(new Error(`unexpected ${method}`));
  });
}

describe("loadCatalog", () => {
  // Every model list races an 8 s timer; fake timers keep it from outliving the test.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("puts the configured provider first with the configured model ahead of the listed ones", async () => {
    server({
      config: { model_provider: "hibox", model: "gpt-main" },
      defaultModels: ["gpt-small", "gpt-main", "gpt-large"],
      providers: [{ id: "hibox", name: "Hibox" }],
    });
    const catalog = await loadCatalog("/work");
    expect(catalog.providers).toEqual([{ id: "hibox", name: "hibox", models: ["gpt-main", "gpt-small", "gpt-large"], error: null }]);
    expect(catalog.defaultChoice).toEqual({ provider: "hibox", model: "gpt-main" });
  });

  it("reads the config of the given workspace and lists the default provider without naming it", async () => {
    server({ config: { model_provider: "hibox" }, defaultModels: ["m"] });
    await loadCatalog("C:\\work\\app");
    expect(request).toHaveBeenCalledWith("config/read", { cwd: "C:\\work\\app" });
    expect(request).toHaveBeenCalledWith("model/list", { includeHidden: true });
    expect(request).not.toHaveBeenCalledWith("model/list", { modelProvider: "hibox", includeHidden: true });
  });

  it("falls back to local-proxy when the config names no provider", async () => {
    server({ config: {}, defaultModels: ["m1"] });
    const catalog = await loadCatalog("/work");
    expect(catalog.providers[0]).toMatchObject({ id: "local-proxy", name: "local-proxy" });
    expect(catalog.defaultChoice).toEqual({ provider: "local-proxy", model: "m1" });
  });

  it("chooses the first listed model when none is configured, and none when nothing is listed", async () => {
    server({ config: { model_provider: "hibox" }, defaultModels: ["first", "second"] });
    expect((await loadCatalog("/work")).defaultChoice).toEqual({ provider: "hibox", model: "first" });
    server({ config: { model_provider: "hibox" }, defaultModels: [] });
    expect((await loadCatalog("/work")).defaultChoice).toEqual({ provider: "hibox", model: "" });
  });

  it("adds every other provider with its own models, each asked by id", async () => {
    server({
      config: { model_provider: "hibox", model: "gpt-main" },
      defaultModels: ["gpt-main"],
      providers: [
        { id: "hibox", name: "Hibox" },
        { id: "ollama", name: "Ollama" },
        { id: "lmstudio", name: "LM Studio" },
      ],
      models: { ollama: ["llama3"], lmstudio: ["qwen", "phi"] },
    });
    const catalog = await loadCatalog("/work");
    expect(catalog.providers.slice(1)).toEqual([
      { id: "ollama", name: "Ollama", models: ["llama3"], error: null },
      { id: "lmstudio", name: "LM Studio", models: ["qwen", "phi"], error: null },
    ]);
    expect(request).toHaveBeenCalledWith("model/list", { modelProvider: "ollama", includeHidden: true });
  });

  it("leaves out the built-in openai provider unless it is the configured one", async () => {
    const providers = [
      { id: "openai", name: "OpenAI" },
      { id: "hibox", name: "Hibox" },
    ];
    server({ config: { model_provider: "hibox" }, defaultModels: ["m"], providers, models: { openai: ["gpt"] } });
    expect((await loadCatalog("/work")).providers.map((p) => p.id)).toEqual(["hibox"]);
    server({ config: { model_provider: "openai" }, defaultModels: ["gpt"], providers, models: { hibox: ["m"] } });
    expect((await loadCatalog("/work")).providers.map((p) => p.id)).toEqual(["openai", "hibox"]);
  });

  it("keeps the configured model and says why when the default provider's list fails", async () => {
    server({ config: { model_provider: "hibox", model: "gpt-main" }, defaultModels: new Error("connection refused") });
    const catalog = await loadCatalog("/work");
    expect(catalog.providers[0]).toEqual({ id: "hibox", name: "hibox", models: ["gpt-main"], error: "Error: connection refused" });
    expect(catalog.defaultChoice).toEqual({ provider: "hibox", model: "gpt-main" });
  });

  it("keeps a provider that fails or lists nothing, with the reason", async () => {
    server({
      config: { model_provider: "hibox" },
      defaultModels: ["m"],
      providers: [
        { id: "down", name: "Down" },
        { id: "empty", name: "Empty" },
      ],
      models: { down: new Error("401 Unauthorized"), empty: [] },
    });
    expect((await loadCatalog("/work")).providers.slice(1)).toEqual([
      { id: "down", name: "Down", models: [], error: "Error: 401 Unauthorized" },
      { id: "empty", name: "Empty", models: [], error: "no models returned" },
    ]);
  });

  it("shows only the default provider when the provider list cannot be read", async () => {
    server({ config: { model_provider: "hibox" }, defaultModels: ["m"], providers: new Error("method not found") });
    expect((await loadCatalog("/work")).providers).toEqual([{ id: "hibox", name: "hibox", models: ["m"], error: null }]);
  });

  it("gives up on a provider that does not answer after 8 seconds, not before", async () => {
    server({
      config: { model_provider: "hibox" },
      defaultModels: ["m"],
      providers: [{ id: "slow", name: "Slow" }],
      models: { slow: "never" },
    });
    let done = false;
    const pending = loadCatalog("/work").then((catalog) => {
      done = true;
      return catalog;
    });
    await vi.advanceTimersByTimeAsync(7999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).providers[1]).toEqual({ id: "slow", name: "Slow", models: [], error: "Error: timed out" });
  });

  it("fails when the config itself cannot be read", async () => {
    request.mockRejectedValue(new Error("config/read: invalid config.toml"));
    await expect(loadCatalog("/work")).rejects.toThrow("invalid config.toml");
  });
});
