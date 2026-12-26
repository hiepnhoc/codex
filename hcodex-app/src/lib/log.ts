/** One logged value as text. It must not throw: it runs inside other code's `console.error`. */
export function logText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) {
    // WebKit's stack holds the frames only, Chromium's starts with the name and the message.
    const what = `${value.name}: ${value.message}`;
    if (!value.stack) return what;
    return value.stack.includes(value.message) ? value.stack : `${what}\n${value.stack}`;
  }
  try {
    // `undefined` and functions have no JSON.
    return JSON.stringify(value) ?? String(value);
  } catch {
    // An object that refers to itself, a BigInt.
    return Object.prototype.toString.call(value);
  }
}

/**
 * Sends the page's errors, and what it writes with `console.error` and `console.warn`, to
 * `send`; the console still gets them. The desktop window has no console a user can open.
 */
export function forwardLogs(
  page: Pick<Window, "addEventListener">,
  target: Pick<Console, "error" | "warn">,
  send: (level: string, message: string) => void,
) {
  const forward = (level: string, ...args: unknown[]) => send(level, args.map(logText).join(" "));
  page.addEventListener("error", (e) => (e.error ? forward("error", e.error) : forward("error", e.message)));
  page.addEventListener("unhandledrejection", (e) => forward("unhandledrejection", e.reason));
  for (const level of ["error", "warn"] as const) {
    const original = target[level].bind(target);
    target[level] = (...args: unknown[]) => {
      original(...args);
      forward(level, ...args);
    };
  }
}
