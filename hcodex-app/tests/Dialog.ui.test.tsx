// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { act, fireEvent, flush, render, screen } from "./dom";
import { DialogHost } from "../src/components/Dialog";
import { askUser, type DialogQuestion } from "../src/lib/dialog";

const QUESTION: DialogQuestion = {
  title: "Save ghi chú.md?",
  text: "Your edits are lost otherwise.",
  choices: [
    { id: "drop", label: "Don't save", tone: "danger" },
    { id: "save", label: "Save", tone: "primary" },
  ],
};

/** Asks, and tells what the answer was once there is one. */
function ask(question: DialogQuestion = QUESTION) {
  const result: { answer?: string | null } = {};
  act(() => {
    void askUser(question).then((answer) => (result.answer = answer));
  });
  return result;
}

const dialog = () => screen.queryByRole("alertdialog");
const buttons = () => screen.getAllByRole("button").map((b) => b.textContent);
const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await flush();
  });
};

describe("askUser", () => {
  it("shows the question, with Cancel before the choices, and nothing when there is none", async () => {
    render(<DialogHost />);
    expect(dialog()).toBeNull();
    ask();
    expect(dialog()!.getAttribute("aria-modal")).toBe("true");
    expect(document.getElementById(dialog()!.getAttribute("aria-labelledby")!)!.textContent).toBe("Save ghi chú.md?");
    expect(document.getElementById(dialog()!.getAttribute("aria-describedby")!)!.textContent).toBe("Your edits are lost otherwise.");
    expect(buttons()).toEqual(["Cancel", "Don't save", "Save"]);
    await click("Cancel");
  });

  it.each([
    ["Save", "save"],
    ["Don't save", "drop"],
    ["Cancel", null],
  ])("answers a click on %s, and goes away", async (name, answer) => {
    render(<DialogHost />);
    const asked = ask();
    await click(name);
    expect(asked.answer).toBe(answer);
    expect(dialog()).toBeNull();
  });

  it("puts one question after the other", async () => {
    render(<DialogHost />);
    const first = ask({ ...QUESTION, title: "First" });
    const second = ask({ ...QUESTION, title: "Second" });
    expect(document.querySelector(".dialog-title")!.textContent).toBe("First");
    await click("Save");
    expect(first.answer).toBe("save");
    expect(second.answer).toBeUndefined();
    expect(document.querySelector(".dialog-title")!.textContent).toBe("Second");
    // The second question gets the keyboard as well, on its own Cancel.
    expect(document.activeElement!.textContent).toBe("Cancel");
    await click("Cancel");
    expect(second.answer).toBeNull();
  });

  it("still shows a question that was asked before anything could draw it", async () => {
    const asked = ask();
    render(<DialogHost />);
    await click("Save");
    expect(asked.answer).toBe("save");
  });
});

describe("the keyboard", () => {
  it("starts on Cancel, so an Enter meant for something else drops nothing, and goes back where it was", async () => {
    render(
      <>
        <input aria-label="behind" />
        <DialogHost />
      </>,
    );
    screen.getByLabelText("behind").focus();
    ask();
    expect(document.activeElement!.textContent).toBe("Cancel");
    await click("Cancel");
    expect(document.activeElement).toBe(screen.getByLabelText("behind"));
  });

  it("takes Escape for Cancel", async () => {
    render(<DialogHost />);
    const asked = ask();
    await act(async () => {
      press("Escape");
      await flush();
    });
    expect(asked.answer).toBeNull();
    expect(dialog()).toBeNull();
  });

  it("stays inside: Tab goes round the buttons, both ways", async () => {
    render(<DialogHost />);
    ask();
    const seen = ["Tab", "Tab", "Tab"].map((key) => {
      press(key);
      return document.activeElement!.textContent;
    });
    expect(seen).toEqual(["Don't save", "Save", "Cancel"]);
    press("Tab", { shiftKey: true });
    expect(document.activeElement!.textContent).toBe("Save");
    await click("Cancel");
  });

  it("does not reach the app behind the question", async () => {
    const behind: string[] = [];
    render(
      <div onKeyDown={(e) => behind.push(e.key)}>
        <DialogHost />
      </div>,
    );
    ask();
    press("s", { ctrlKey: true });
    expect(behind).toEqual([]);
    await click("Cancel");
  });
});
