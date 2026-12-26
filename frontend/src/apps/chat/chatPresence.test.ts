import { describe, expect, test } from "bun:test";
import { chatPresence } from "@/apps/chat/chatPresence";

describe("chatPresence: the header shows the state of the chat you are in", () => {
  test("a plain chat is quiet while idle (today's header)", () => expect(chatPresence({ session: null, thinking: false })).toEqual({ ring: null, word: undefined }));
  test("a plain chat says Thinking while the companion answers", () => expect(chatPresence({ session: null, thinking: true })).toEqual({ ring: "thinking", word: "Thinking" }));
  test("a coding chat shows its own session's state", () => {
    expect(chatPresence({ session: { state: "needs_you" }, thinking: false })).toEqual({ ring: "needs-you", word: "Needs you" });
    expect(chatPresence({ session: { state: "working" }, thinking: false })).toEqual({ ring: "working", word: "Working" });
    expect(chatPresence({ session: { state: "done" }, thinking: false })).toEqual({ ring: "done", word: "Done" });
    expect(chatPresence({ session: { state: "failed" }, thinking: false })).toEqual({ ring: "needs-you", word: "Failed" });
    expect(chatPresence({ session: { state: "idle" }, thinking: false })).toEqual({ ring: "idle", word: "Idle" });
  });
  test("a companion answer never hides a waiting or working agent", () => {
    expect(chatPresence({ session: { state: "needs_you" }, thinking: true }).ring).toBe("needs-you");
    expect(chatPresence({ session: { state: "working" }, thinking: true }).ring).toBe("working");
    expect(chatPresence({ session: { state: "idle" }, thinking: true }).ring).toBe("thinking");
  });
  test("a helper's needs-you bubbles up to its parent's ring", () => {
    expect(chatPresence({ session: { state: "working" }, thinking: false, childStates: ["done", "needs_you"] })).toEqual({ ring: "needs-you", word: "A helper needs you" });
    expect(chatPresence({ session: { state: "working" }, thinking: false, childStates: ["done"] }).ring).toBe("working");
  });
});
