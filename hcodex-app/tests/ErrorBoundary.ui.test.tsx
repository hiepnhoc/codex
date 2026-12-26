// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "./dom";
import { ErrorBoundary } from "../src/components/ErrorBoundary";

function Broken({ error }: { error: unknown }): never {
  throw error;
}

beforeEach(() => {
  // React writes the error there, which is what puts it in the app's log.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("ErrorBoundary", () => {
  it("is not there while nothing breaks", () => {
    render(
      <ErrorBoundary>
        <p>the app</p>
      </ErrorBoundary>,
    );
    expect(document.body.textContent).toBe("the app");
  });

  it("shows what broke, with where, instead of an empty window", () => {
    render(
      <ErrorBoundary>
        <Broken error={new TypeError("không đọc được tệp")} />
      </ErrorBoundary>,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Something in the app broke");
    expect(alert.textContent).toContain("TypeError: không đọc được tệp");
    expect(alert.querySelector("pre")!.textContent).toContain("ErrorBoundary.ui.test");
  });

  it.each([[null], [undefined], ["a plain string"]])("shows it as well when what was thrown is not an error: %j", (error) => {
    render(
      <ErrorBoundary>
        <Broken error={error} />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert").textContent).toContain(error ?? "unknown error");
  });

  it("starts the app again on Reload", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    render(
      <ErrorBoundary>
        <Broken error={new Error("x")} />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
