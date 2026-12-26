// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "./dom";

import { Resizer, useStoredWidth } from "../src/components/Resizer";

/** jsdom has no pointer capture; the handle gets a pair of spies instead. */
function handle() {
  const el = screen.getByRole("separator");
  const capture = vi.fn();
  const release = vi.fn();
  Object.assign(el, { setPointerCapture: capture, releasePointerCapture: release });
  return { el, capture, release };
}

function setup(edge: "left" | "right" = "right") {
  const onDrag = vi.fn();
  const onReset = vi.fn();
  const view = render(<Resizer edge={edge} onDrag={onDrag} onReset={onReset} />);
  return { ...handle(), onDrag, onReset, view };
}

describe("Resizer: the handle", () => {
  it("is a vertical separator on the edge it was given", () => {
    const right = setup("right");
    expect(right.el.getAttribute("aria-orientation")).toBe("vertical");
    expect(right.el.classList.contains("resizer")).toBe(true);
    expect(right.el.classList.contains("right")).toBe(true);
    expect(right.el.classList.contains("left")).toBe(false);
    right.view.unmount();

    const left = setup("left");
    expect(left.el.classList.contains("left")).toBe(true);
    expect(left.el.classList.contains("right")).toBe(false);
  });

  it("says how to use it in its tooltip", () => {
    const { el } = setup();
    expect(el.getAttribute("title")).toBe("Drag to resize, double-click to reset");
  });

  it("is not dragging until it is pressed", () => {
    const { el } = setup();
    expect(el.classList.contains("dragging")).toBe(false);
    expect(document.body.classList.contains("resizing")).toBe(false);
  });
});

describe("Resizer: dragging", () => {
  it("captures the pointer that pressed it, so the drag goes on over other panels", () => {
    const { el, capture } = setup();
    fireEvent.pointerDown(el, { pointerId: 7 });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(7);
  });

  it("cancels the press's default action, which would start a text selection", () => {
    const { el } = setup();
    // fireEvent returns false when the handler called preventDefault.
    expect(fireEvent.pointerDown(el, { pointerId: 1 })).toBe(false);
  });

  it("marks the handle and the whole window while it is held", () => {
    const { el } = setup();
    fireEvent.pointerDown(el, { pointerId: 1 });
    expect(el.classList.contains("dragging")).toBe(true);
    expect(document.body.classList.contains("resizing")).toBe(true);
  });

  it("reports the pointer's x for every move while it is held", () => {
    const { el, onDrag } = setup();
    fireEvent.pointerDown(el, { pointerId: 1 });
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 310 });
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 295 });
    expect(onDrag.mock.calls).toEqual([[310], [295]]);
  });

  it("reports nothing for a pointer that only passes over it", () => {
    const { el, onDrag } = setup();
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 310 });
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("reports an x of 0, at the left edge of the window", () => {
    const { el, onDrag } = setup();
    fireEvent.pointerDown(el, { pointerId: 1 });
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 0 });
    expect(onDrag).toHaveBeenCalledWith(0);
  });

  it("ends the drag and gives the pointer back on release", () => {
    const { el, onDrag, release } = setup();
    fireEvent.pointerDown(el, { pointerId: 3 });
    fireEvent.pointerUp(el, { pointerId: 3 });
    expect(release).toHaveBeenCalledWith(3);
    expect(el.classList.contains("dragging")).toBe(false);
    expect(document.body.classList.contains("resizing")).toBe(false);

    fireEvent.pointerMove(el, { pointerId: 3, clientX: 500 });
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("ends the drag when the system cancels the pointer, without releasing a capture it lost", () => {
    const { el, onDrag, release } = setup();
    fireEvent.pointerDown(el, { pointerId: 1 });
    fireEvent.pointerCancel(el, { pointerId: 1 });
    expect(release).not.toHaveBeenCalled();
    expect(el.classList.contains("dragging")).toBe(false);
    expect(document.body.classList.contains("resizing")).toBe(false);

    fireEvent.pointerMove(el, { pointerId: 1, clientX: 500 });
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("can be dragged again after a release", () => {
    const { el, onDrag } = setup();
    fireEvent.pointerDown(el, { pointerId: 1 });
    fireEvent.pointerUp(el, { pointerId: 1 });
    fireEvent.pointerDown(el, { pointerId: 2 });
    fireEvent.pointerMove(el, { pointerId: 2, clientX: 222 });
    expect(onDrag.mock.calls).toEqual([[222]]);
  });

  it("clears the window's mark when its panel goes away in the middle of a drag", () => {
    const { el, view } = setup();
    fireEvent.pointerDown(el, { pointerId: 1 });
    expect(document.body.classList.contains("resizing")).toBe(true);
    view.unmount();
    expect(document.body.classList.contains("resizing")).toBe(false);
  });

  it("never resets while dragging", () => {
    const { el, onReset } = setup();
    fireEvent.pointerDown(el, { pointerId: 1 });
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 100 });
    fireEvent.pointerUp(el, { pointerId: 1 });
    expect(onReset).not.toHaveBeenCalled();
  });
});

describe("Resizer: double-click", () => {
  it("asks for the default size", () => {
    const { el, onReset, onDrag } = setup();
    fireEvent.doubleClick(el);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onDrag).not.toHaveBeenCalled();
  });
});

describe("useStoredWidth", () => {
  const KEY = "hcodex.testWidth";

  beforeEach(() => {
    localStorage.clear();
  });

  it("starts from the given width when nothing was saved", () => {
    const { result } = renderHook(() => useStoredWidth(KEY, 252));
    expect(result.current[0]).toBe(252);
    // Reading a width is not a reason to write one.
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("starts from the saved width", () => {
    localStorage.setItem(KEY, "318");
    const { result } = renderHook(() => useStoredWidth(KEY, 252));
    expect(result.current[0]).toBe(318);
  });

  it.each([
    ["text that is not a number", "wide"],
    ["zero", "0"],
    ["a negative width", "-40"],
    ["an empty value", ""],
    ["Infinity", "Infinity"],
    ["a JSON object", '{"w":300}'],
  ])("ignores a saved value that is %s", (_what, saved) => {
    localStorage.setItem(KEY, saved);
    const { result } = renderHook(() => useStoredWidth(KEY, 252));
    expect(result.current[0]).toBe(252);
  });

  it("keeps a width under its own key", () => {
    localStorage.setItem("hcodex.sideWidth", "300");
    localStorage.setItem("hcodex.rightWidth", "520");
    const side = renderHook(() => useStoredWidth("hcodex.sideWidth", 1));
    const right = renderHook(() => useStoredWidth("hcodex.rightWidth", 1));
    expect(side.result.current[0]).toBe(300);
    expect(right.result.current[0]).toBe(520);
  });

  it("saves a new width and returns it", () => {
    const { result } = renderHook(() => useStoredWidth(KEY, 252));
    act(() => result.current[1](300));
    expect(result.current[0]).toBe(300);
    expect(localStorage.getItem(KEY)).toBe("300");
  });

  it("rounds a width to whole pixels", () => {
    const { result } = renderHook(() => useStoredWidth(KEY, 252));
    act(() => result.current[1](300.6));
    expect(result.current[0]).toBe(301);
    expect(localStorage.getItem(KEY)).toBe("301");
    act(() => result.current[1](299.4));
    expect(result.current[0]).toBe(299);
  });

  it("writes nothing when the width, once rounded, did not change", () => {
    const { result } = renderHook(() => useStoredWidth(KEY, 252));
    const write = vi.spyOn(Storage.prototype, "setItem");
    act(() => result.current[1](252));
    act(() => result.current[1](252.3));
    expect(write).not.toHaveBeenCalled();
    expect(result.current[0]).toBe(252);

    act(() => result.current[1](260));
    act(() => result.current[1](260.2));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(KEY, "260");
  });

  // It is read while the app starts: an error there would leave an empty window.
  it("starts from the given width, and still resizes, where there is no storage", () => {
    const refuse = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    const { result } = renderHook(() => useStoredWidth(KEY, 252));
    expect(result.current[0]).toBe(252);
    act(() => result.current[1](300));
    expect(result.current[0]).toBe(300);
  });

  it("goes back to an earlier width", () => {
    const { result } = renderHook(() => useStoredWidth(KEY, 252));
    act(() => result.current[1](300));
    act(() => result.current[1](252));
    expect(result.current[0]).toBe(252);
    expect(localStorage.getItem(KEY)).toBe("252");
  });

  it("hands out the same setter on every render, so a drag handler can keep it", () => {
    const { result, rerender } = renderHook(() => useStoredWidth(KEY, 252));
    const first = result.current[1];
    act(() => first(300));
    rerender();
    expect(result.current[1]).toBe(first);
  });

  it("reads the saved width once: a later change of the default does not move the panel", () => {
    const { result, rerender } = renderHook(({ initial }) => useStoredWidth(KEY, initial), { initialProps: { initial: 252 } });
    rerender({ initial: 400 });
    expect(result.current[0]).toBe(252);
  });
});
