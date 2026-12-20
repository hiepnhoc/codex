// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "./dom";

import { ModelPicker } from "../src/components/ModelPicker";
import type { Catalog, ProviderModels } from "../src/lib/models";
import type { ModelChoice } from "../src/lib/store";

const provider = (id: string, models: string[], error: string | null = null): ProviderModels => ({ id, name: id, models, error });

/** Two providers with models (one model id is on both), one that cannot be reached, one that lists nothing. */
const CATALOG: Catalog = {
  defaultChoice: { provider: "hibox", model: "claude-sonnet-4" },
  providers: [
    provider("hibox", ["claude-sonnet-4", "claude-opus-4", "gpt-5"]),
    provider("openrouter", ["gpt-5", "Gemini-2.5-Pro"]),
    provider("ollama", [], "Error: timed out"),
    provider("empty-gw", []),
  ],
};

const scrollIntoView = vi.fn();

function setup(value: ModelChoice = { provider: "hibox", model: "claude-opus-4" }, catalog: Catalog = CATALOG) {
  const onChange = vi.fn();
  const view = render(<ModelPicker catalog={catalog} value={value} onChange={onChange} />);
  return { onChange, view, value };
}

const button = () => document.querySelector<HTMLButtonElement>(".model-button")!;
const menu = () => document.querySelector<HTMLElement>(".model-menu");
const search = () => screen.getByPlaceholderText<HTMLInputElement>("Search models or providers");
const open = () => fireEvent.click(button());
const type = (text: string) => fireEvent.change(search(), { target: { value: text } });
const options = () => screen.queryAllByRole("option");
/** What the list shows, as `provider/model`, in order. */
const listed = () => {
  let group = "";
  const out: string[] = [];
  for (const el of Array.from(document.querySelectorAll(".model-list .model-group, .model-list .model-option"))) {
    if (el.classList.contains("model-group")) group = el.textContent?.trim() ?? "";
    else out.push(`${group}/${el.textContent}`);
  }
  return out;
};
const activeOption = () => document.querySelector(".model-option.active")?.textContent ?? null;
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(search(), { key: k, ...init });

beforeEach(() => {
  // jsdom has no layout, so no scrollIntoView either.
  Element.prototype.scrollIntoView = scrollIntoView;
});

describe("ModelPicker: the button", () => {
  it("shows the model and its provider, and both in the tooltip", () => {
    setup({ provider: "hibox", model: "claude-opus-4" });
    expect(button().querySelector(".ellipsis")?.textContent).toBe("claude-opus-4");
    expect(button().querySelector(".provider")?.textContent).toBe("hibox");
    expect(button().getAttribute("title")).toBe("hibox · claude-opus-4");
  });

  it("asks for a choice when no model is set", () => {
    setup({ provider: "hibox", model: "" });
    expect(button().querySelector(".ellipsis")?.textContent).toBe("Choose a model");
    expect(button().querySelector(".provider")?.textContent).toBe("hibox");
  });

  it("shows no provider tag before the catalog is loaded", () => {
    setup({ provider: "", model: "" }, { defaultChoice: { provider: "", model: "" }, providers: [] });
    expect(button().querySelector(".provider")).toBeNull();
    expect(button().textContent).toBe("Choose a model");
  });

  it("shows a model the provider did not list, such as a custom id", () => {
    setup({ provider: "openrouter", model: "mô-hình-tiếng-việt/thử-nghiệm" });
    expect(button().querySelector(".ellipsis")?.textContent).toBe("mô-hình-tiếng-việt/thử-nghiệm");
  });

  it("announces a list box that is closed", () => {
    setup();
    expect(button().getAttribute("aria-haspopup")).toBe("listbox");
    expect(button().getAttribute("aria-expanded")).toBe("false");
    expect(button().classList.contains("open")).toBe(false);
    expect(menu()).toBeNull();
  });
});

describe("ModelPicker: opening and closing", () => {
  it("opens the menu on a click, with the search field focused", () => {
    setup();
    open();
    expect(menu()).not.toBeNull();
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(button().classList.contains("open")).toBe(true);
    expect(document.activeElement).toBe(search());
  });

  it("closes on a second click of the button", () => {
    setup();
    open();
    open();
    expect(menu()).toBeNull();
    expect(button().getAttribute("aria-expanded")).toBe("false");
  });

  it("closes on Escape in the search field, without choosing", () => {
    const { onChange } = setup();
    open();
    key("Escape");
    expect(menu()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closes when the mouse is pressed outside the picker", () => {
    const { onChange } = setup();
    open();
    fireEvent.mouseDown(document.body);
    expect(menu()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("stays open when the mouse is pressed inside the menu or on the button", () => {
    setup();
    open();
    fireEvent.mouseDown(search());
    fireEvent.mouseDown(screen.getByRole("listbox"));
    fireEvent.mouseDown(button());
    expect(menu()).not.toBeNull();
  });

  it("stops listening for outside presses once closed", () => {
    setup();
    const remove = vi.spyOn(document, "removeEventListener");
    open();
    key("Escape");
    expect(remove.mock.calls.some(([type]) => type === "mousedown")).toBe(true);
    // A press outside a closed picker changes nothing.
    fireEvent.mouseDown(document.body);
    expect(menu()).toBeNull();
  });

  it("forgets the search text when it is opened again", () => {
    setup();
    open();
    type("gpt");
    open();
    open();
    expect(search().value).toBe("");
    expect(options()).toHaveLength(5);
  });

  it("forgets the search text after Escape too", () => {
    setup();
    open();
    type("gpt");
    key("Escape");
    open();
    expect(search().value).toBe("");
  });
});

describe("ModelPicker: the list", () => {
  it("lists every provider's models under the provider's name, in catalog order", () => {
    setup();
    open();
    expect(listed()).toEqual([
      "hibox/claude-sonnet-4",
      "hibox/claude-opus-4",
      "hibox/gpt-5",
      "openrouter/gpt-5",
      "openrouter/Gemini-2.5-Pro",
    ]);
  });

  it("names each provider once, above its first model", () => {
    setup();
    open();
    const groups = Array.from(document.querySelectorAll(".model-list .model-group")).map((g) => g.textContent?.trim());
    expect(groups.filter((g) => g === "hibox")).toHaveLength(1);
    expect(groups.filter((g) => g === "openrouter")).toHaveLength(1);
  });

  it("marks the current model, and only it", () => {
    setup({ provider: "hibox", model: "claude-opus-4" });
    open();
    const selected = options().filter((o) => o.getAttribute("aria-selected") === "true");
    expect(selected.map((o) => o.textContent)).toEqual(["claude-opus-4"]);
    expect(selected[0].querySelector("svg.icon")).not.toBeNull();
    expect(options().filter((o) => o.querySelector("svg.icon"))).toHaveLength(1);
  });

  it("marks a model only under the provider in use when two providers list it", () => {
    setup({ provider: "openrouter", model: "gpt-5" });
    open();
    const selected = options().filter((o) => o.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(listed()[options().indexOf(selected[0])]).toBe("openrouter/gpt-5");
  });

  it("marks nothing when the current model is a custom one", () => {
    setup({ provider: "hibox", model: "not-in-the-list" });
    open();
    expect(options().some((o) => o.getAttribute("aria-selected") === "true")).toBe(false);
  });

  it("starts on the current model", () => {
    setup({ provider: "openrouter", model: "gpt-5" });
    open();
    const active = document.querySelectorAll(".model-option.active");
    expect(active).toHaveLength(1);
    expect(options().indexOf(active[0] as HTMLElement)).toBe(3);
  });

  it("starts on the first model when the current one is not listed", () => {
    setup({ provider: "hibox", model: "not-in-the-list" });
    open();
    expect(activeOption()).toBe("claude-sonnet-4");
  });

  it("scrolls the model it starts on into view", () => {
    setup({ provider: "openrouter", model: "Gemini-2.5-Pro" });
    open();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    const contexts = scrollIntoView.mock.contexts;
    expect(contexts[contexts.length - 1]).toBe(document.querySelector(".model-option.active"));
  });

  it("says nothing matches, quoting an empty search, when the catalog has no models at all", () => {
    setup({ provider: "", model: "" }, { defaultChoice: { provider: "", model: "" }, providers: [] });
    open();
    expect(options()).toHaveLength(0);
    expect(screen.getByRole("listbox").textContent).toBe('No model matches "".');
  });
});

describe("ModelPicker: providers without models", () => {
  it("lists a provider that failed as unreachable, with the reason in its tooltip", () => {
    setup();
    open();
    const row = Array.from(document.querySelectorAll<HTMLElement>(".model-list .model-group")).find((g) => g.textContent?.startsWith("ollama"))!;
    expect(row.textContent).toBe("ollama unreachable");
    expect(row.getAttribute("title")).toBe("Error: timed out");
    expect(row.querySelector(".warn")?.textContent).toBe("unreachable");
  });

  it("lists a provider that answered with an empty list as having no models", () => {
    setup();
    open();
    const row = Array.from(document.querySelectorAll<HTMLElement>(".model-list .model-group")).find((g) => g.textContent?.startsWith("empty-gw"))!;
    expect(row.textContent).toBe("empty-gw no models");
    expect(row.getAttribute("title")).toBe("");
  });

  it("puts them after the models, and offers none of them as an option", () => {
    setup();
    open();
    const rows = Array.from(document.querySelectorAll(".model-list > *"));
    const lastOption = rows.map((r) => r.querySelector("[role=option]") !== null).lastIndexOf(true);
    const firstUnavailable = rows.findIndex((r) => r.textContent?.startsWith("ollama"));
    expect(firstUnavailable).toBeGreaterThan(lastOption);
    expect(options().map((o) => o.textContent)).not.toContain("ollama");
  });

  it("hides them as soon as something is searched for, even their own name", () => {
    setup();
    open();
    type("ollama");
    expect(screen.queryByText("unreachable")).toBeNull();
    expect(screen.queryByText("no models")).toBeNull();
    expect(screen.getByRole("listbox").textContent).toBe('No model matches "ollama".');
  });

  it("shows them again when the search is cleared", () => {
    setup();
    open();
    type("gpt");
    type("");
    expect(screen.getByText("unreachable")).not.toBeNull();
    expect(screen.getByText("no models")).not.toBeNull();
  });
});

describe("ModelPicker: search", () => {
  it("keeps the models whose id contains the text", () => {
    setup();
    open();
    type("claude");
    expect(listed()).toEqual(["hibox/claude-sonnet-4", "hibox/claude-opus-4"]);
  });

  it("keeps every model of a provider whose name contains the text", () => {
    setup();
    open();
    type("openrouter");
    expect(listed()).toEqual(["openrouter/gpt-5", "openrouter/Gemini-2.5-Pro"]);
  });

  it("needs every word, each in the model or in the provider", () => {
    setup();
    open();
    type("gpt hibox");
    expect(listed()).toEqual(["hibox/gpt-5"]);
    type("router gpt");
    expect(listed()).toEqual(["openrouter/gpt-5"]);
    type("claude openrouter");
    expect(listed()).toEqual([]);
  });

  it("ignores case, in the text and in the model id", () => {
    setup();
    open();
    type("GEMINI");
    expect(listed()).toEqual(["openrouter/Gemini-2.5-Pro"]);
    type("HiBox OPUS");
    expect(listed()).toEqual(["hibox/claude-opus-4"]);
  });

  it("ignores spaces around and between the words", () => {
    setup();
    open();
    type("   gpt \t  hibox  ");
    expect(listed()).toEqual(["hibox/gpt-5"]);
  });

  it("lists everything for a search of spaces only", () => {
    setup();
    open();
    type("   ");
    expect(options()).toHaveLength(5);
  });

  it("finds a model named in Vietnamese by a word with its diacritics", () => {
    const catalog: Catalog = {
      defaultChoice: { provider: "nội-bộ", model: "mô-hình-tiếng-việt" },
      providers: [provider("nội-bộ", ["mô-hình-tiếng-việt", "MÔ-HÌNH-LỚN"]), provider("hibox", ["gpt-5"])],
    };
    setup({ provider: "hibox", model: "gpt-5" }, catalog);
    open();
    type("tiếng");
    expect(listed()).toEqual(["nội-bộ/mô-hình-tiếng-việt"]);
    type("mô-hình");
    expect(listed()).toEqual(["nội-bộ/mô-hình-tiếng-việt", "nội-bộ/MÔ-HÌNH-LỚN"]);
    type("NỘI");
    expect(listed()).toEqual(["nội-bộ/mô-hình-tiếng-việt", "nội-bộ/MÔ-HÌNH-LỚN"]);
  });

  it("says nothing matches, quoting the search as typed", () => {
    setup();
    open();
    type("Mistral 7B");
    expect(options()).toHaveLength(0);
    expect(screen.getByRole("listbox").textContent).toBe('No model matches "Mistral 7B".');
  });

  it("starts on the first match, even when the current model is among the matches", () => {
    setup({ provider: "openrouter", model: "gpt-5" });
    open();
    type("gpt");
    expect(listed()).toEqual(["hibox/gpt-5", "openrouter/gpt-5"]);
    expect(options()[0].classList.contains("active")).toBe(true);
    expect(options()[1].classList.contains("active")).toBe(false);
    // The current model keeps its mark; only the starting point moved.
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
  });

  it("goes back to the current model when the search is cleared", () => {
    setup({ provider: "openrouter", model: "gpt-5" });
    open();
    type("gpt");
    type("");
    expect(options().findIndex((o) => o.classList.contains("active"))).toBe(3);
  });

  it("names the provider above a match that is alone in its group", () => {
    setup();
    open();
    type("gemini");
    const groups = Array.from(document.querySelectorAll(".model-list .model-group")).map((g) => g.textContent);
    expect(groups).toEqual(["openrouter"]);
  });
});

describe("ModelPicker: keyboard", () => {
  it("moves down one model per ArrowDown", () => {
    setup({ provider: "hibox", model: "claude-sonnet-4" });
    open();
    key("ArrowDown");
    expect(activeOption()).toBe("claude-opus-4");
    key("ArrowDown");
    key("ArrowDown");
    expect(options().findIndex((o) => o.classList.contains("active"))).toBe(3);
  });

  it("stops at the last model", () => {
    setup({ provider: "openrouter", model: "Gemini-2.5-Pro" });
    open();
    key("ArrowDown");
    key("ArrowDown");
    expect(activeOption()).toBe("Gemini-2.5-Pro");
    expect(options().findIndex((o) => o.classList.contains("active"))).toBe(4);
  });

  it("moves up one model per ArrowUp and stops at the first", () => {
    setup({ provider: "hibox", model: "claude-opus-4" });
    open();
    key("ArrowUp");
    expect(activeOption()).toBe("claude-sonnet-4");
    key("ArrowUp");
    key("ArrowUp");
    expect(options().findIndex((o) => o.classList.contains("active"))).toBe(0);
  });

  it("keeps the arrows from moving the caret in the search field", () => {
    setup();
    open();
    expect(key("ArrowDown")).toBe(false);
    expect(key("ArrowUp")).toBe(false);
  });

  it("scrolls the model it moved to into view", () => {
    setup({ provider: "hibox", model: "claude-sonnet-4" });
    open();
    scrollIntoView.mockClear();
    key("ArrowDown");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(options()[1]);
  });

  it("picks the model it is on with Enter: the model and its provider", () => {
    const { onChange } = setup({ provider: "hibox", model: "claude-sonnet-4" });
    open();
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowDown");
    expect(key("Enter")).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ provider: "openrouter", model: "gpt-5" });
    expect(menu()).toBeNull();
  });

  it("picks the current model again with Enter straight after opening", () => {
    const { onChange } = setup({ provider: "hibox", model: "claude-opus-4" });
    open();
    key("Enter");
    expect(onChange).toHaveBeenCalledWith({ provider: "hibox", model: "claude-opus-4" });
  });

  it("picks the first match with Enter after a search", () => {
    const { onChange } = setup();
    open();
    type("gemini");
    key("Enter");
    expect(onChange).toHaveBeenCalledWith({ provider: "openrouter", model: "Gemini-2.5-Pro" });
    expect(menu()).toBeNull();
  });

  it("does not pick on the Enter that confirms an input method's composition", () => {
    const { onChange } = setup();
    open();
    type("gpt");
    key("Enter", { isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
    expect(search().value).toBe("gpt");
    // The next Enter, once the composition is over, picks.
    key("Enter");
    expect(onChange).toHaveBeenCalledWith({ provider: "hibox", model: "gpt-5" });
  });

  it("does nothing on Enter when nothing matches", () => {
    const { onChange } = setup();
    open();
    type("no such model");
    key("Enter");
    expect(onChange).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it("does nothing on Enter after an arrow key in an empty list", () => {
    const { onChange } = setup();
    open();
    type("no such model");
    key("ArrowDown");
    key("ArrowUp");
    key("Enter");
    expect(onChange).not.toHaveBeenCalled();
    // Typing a search that matches starts on its first match again.
    type("opus");
    key("Enter");
    expect(onChange).toHaveBeenCalledWith({ provider: "hibox", model: "claude-opus-4" });
  });

  it("leaves other keys to the search field", () => {
    const { onChange } = setup();
    open();
    expect(key("a")).toBe(true);
    expect(key("Tab")).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it("starts with an empty search after a pick", () => {
    setup();
    open();
    type("gemini");
    key("Enter");
    open();
    expect(search().value).toBe("");
    expect(options()).toHaveLength(5);
  });
});

describe("ModelPicker: mouse", () => {
  it("picks the clicked model with its provider and closes", () => {
    const { onChange } = setup();
    open();
    fireEvent.click(options()[3]);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ provider: "openrouter", model: "gpt-5" });
    expect(menu()).toBeNull();
  });

  it("moves to the model under the pointer, so Enter picks what is highlighted", () => {
    const { onChange } = setup({ provider: "hibox", model: "claude-sonnet-4" });
    open();
    fireEvent.mouseEnter(options()[4]);
    expect(activeOption()).toBe("Gemini-2.5-Pro");
    expect(document.querySelectorAll(".model-option.active")).toHaveLength(1);
    key("Enter");
    expect(onChange).toHaveBeenCalledWith({ provider: "openrouter", model: "Gemini-2.5-Pro" });
  });

  it("goes on from the model under the pointer with the arrows", () => {
    setup({ provider: "hibox", model: "claude-sonnet-4" });
    open();
    fireEvent.mouseEnter(options()[2]);
    key("ArrowUp");
    expect(activeOption()).toBe("claude-opus-4");
  });
});

describe("ModelPicker: custom model", () => {
  const customButton = () => screen.getByRole("button", { name: "Custom model…" });
  const modelInput = () => screen.getByPlaceholderText<HTMLInputElement>("model id");
  const providerSelect = () => screen.getByTitle<HTMLSelectElement>("provider");

  it("offers a Custom model button under the list, and no form yet", () => {
    setup();
    open();
    expect(customButton()).not.toBeNull();
    expect(screen.queryByPlaceholderText("model id")).toBeNull();
    expect(screen.queryByTitle("provider")).toBeNull();
  });

  it("shows a provider list and a model field, filled with the current choice and focused", () => {
    setup({ provider: "openrouter", model: "gpt-5" });
    open();
    fireEvent.click(customButton());
    expect(screen.queryByRole("button", { name: "Custom model…" })).toBeNull();
    expect(modelInput().value).toBe("gpt-5");
    expect(providerSelect().value).toBe("openrouter");
    expect(document.activeElement).toBe(modelInput());
  });

  it("offers every provider, those without models too: a custom id is how they are used", () => {
    setup();
    open();
    fireEvent.click(customButton());
    expect(within(providerSelect()).getAllByRole("option").map((o) => o.textContent)).toEqual(["hibox", "openrouter", "ollama", "empty-gw"]);
  });

  it("changes the model id as it is typed, keeping the provider", () => {
    const { onChange } = setup({ provider: "openrouter", model: "gpt-5" });
    open();
    fireEvent.click(customButton());
    fireEvent.change(modelInput(), { target: { value: "qwen3-coder:30b" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ provider: "openrouter", model: "qwen3-coder:30b" });
    // Typing does not close the menu.
    expect(menu()).not.toBeNull();
  });

  it("can clear the model id", () => {
    const { onChange } = setup({ provider: "openrouter", model: "gpt-5" });
    open();
    fireEvent.click(customButton());
    fireEvent.change(modelInput(), { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith({ provider: "openrouter", model: "" });
  });

  it("changes the provider, keeping the model id", () => {
    const { onChange } = setup({ provider: "hibox", model: "claude-opus-4" });
    open();
    fireEvent.click(customButton());
    fireEvent.change(providerSelect(), { target: { value: "ollama" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ provider: "ollama", model: "claude-opus-4" });
    expect(menu()).not.toBeNull();
  });

  it("shows the choice its owner now holds", () => {
    const { view, onChange } = setup({ provider: "hibox", model: "claude-opus-4" });
    open();
    fireEvent.click(customButton());
    view.rerender(<ModelPicker catalog={CATALOG} value={{ provider: "ollama", model: "qwen3" }} onChange={onChange} />);
    expect(modelInput().value).toBe("qwen3");
    expect(providerSelect().value).toBe("ollama");
    expect(button().getAttribute("title")).toBe("ollama · qwen3");
  });

  it.each(["Enter", "Escape"])("closes the menu on %s in the model field", (k) => {
    const { onChange } = setup();
    open();
    fireEvent.click(customButton());
    fireEvent.keyDown(modelInput(), { key: k });
    expect(menu()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("stays open on other keys in the model field", () => {
    setup();
    open();
    fireEvent.click(customButton());
    fireEvent.keyDown(modelInput(), { key: "a" });
    fireEvent.keyDown(modelInput(), { key: "ArrowDown" });
    expect(menu()).not.toBeNull();
  });

  it("is back to the button the next time the menu opens", () => {
    setup();
    open();
    fireEvent.click(customButton());
    open();
    open();
    expect(customButton()).not.toBeNull();
    expect(screen.queryByPlaceholderText("model id")).toBeNull();
  });

  it("keeps the list usable while the form is shown", () => {
    const { onChange } = setup();
    open();
    fireEvent.click(customButton());
    fireEvent.click(options()[0]);
    expect(onChange).toHaveBeenCalledWith({ provider: "hibox", model: "claude-sonnet-4" });
    expect(menu()).toBeNull();
  });
});

describe("ModelPicker: a catalog that changes while open", () => {
  it("lists the new models and starts on the current one again", () => {
    const { view, onChange, value } = setup({ provider: "hibox", model: "gpt-5" });
    open();
    key("ArrowUp");
    const next: Catalog = { ...CATALOG, providers: [provider("hibox", ["gpt-5", "gpt-5-mini"])] };
    view.rerender(<ModelPicker catalog={next} value={value} onChange={onChange} />);
    expect(listed()).toEqual(["hibox/gpt-5", "hibox/gpt-5-mini"]);
    expect(activeOption()).toBe("gpt-5");
  });
});
