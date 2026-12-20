/**
 * What a component test needs from Testing Library, plus the unmount after every test: vitest
 * runs here without globals, so Testing Library cannot register its own cleanup.
 *
 * Use from a file that starts with `// @vitest-environment jsdom`.
 */
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

afterEach(cleanup);

// jsdom got `PointerEvent` only in a release that needs a newer Node than CI may run. Without
// it Testing Library sends a plain `Event`, which has no `clientX` and no `pointerId`.
if (typeof window !== "undefined" && typeof window.PointerEvent === "undefined") {
  class PointerEventStandIn extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  }
  const stand = PointerEventStandIn as unknown as typeof PointerEvent;
  window.PointerEvent = stand;
  globalThis.PointerEvent = stand;
}

export { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";

/** Lets promises that are already resolved run their `then`s (a mocked request, an effect). */
export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
