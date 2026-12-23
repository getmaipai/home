import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { toast } from "sonner";
import { notify } from "./notify";

// Spies on the real toaster object (no module mock), so nothing leaks into other test files.
const calls: Array<{ kind: string; args: unknown[] }> = [];
const spies: Array<{ mockRestore: () => void }> = [];
const watch = (kind: "success" | "error" | "warning" | "message") => {
  const spy = kind === "message"
    ? spyOn(toast, "message").mockImplementation(((...args: unknown[]) => { calls.push({ kind, args }); return 1; }) as never)
    : spyOn(toast, kind).mockImplementation(((...args: unknown[]) => { calls.push({ kind, args }); return 1; }) as never);
  spies.push(spy);
};

describe("notify (CHAT-13, one toast style)", () => {
  beforeEach(() => { calls.length = 0; (["success", "error", "warning", "message"] as const).forEach(watch); });
  afterEach(() => { spies.splice(0).forEach((spy) => spy.mockRestore()); });

  test("success, info and problem go to the one toaster with the same options and no per-variant timing", () => {
    notify.success("Saved.");
    notify.info("Checking the picture.", { id: "x" });
    notify.problem("Could not save. Try again.");
    notify.warning("Open the session in Code.");
    expect(calls).toEqual([
      { kind: "success", args: ["Saved."] },
      { kind: "message", args: ["Checking the picture.", { id: "x" }] },
      { kind: "error", args: ["Could not save. Try again."] },
      { kind: "warning", args: ["Open the session in Code."] },
    ]);
  });

  test("options such as id, action and duration pass through untouched", () => {
    const action = { label: "Open", onClick: () => {} };
    notify.problem("Voice input is not ready. Open Settings.", { id: "voice", duration: 20_000, action });
    expect(calls[0]?.args[1]).toEqual({ id: "voice", duration: 20_000, action });
  });

  test("a problem is never raw error text: an Error or an empty line becomes the plain fallback", () => {
    notify.problem(new Error("TypeError: x is undefined") as unknown as string);
    notify.problem("   ");
    expect(calls.map((call) => call.args[0])).toEqual(["That did not work. Try again.", "That did not work. Try again."]);
  });
});
