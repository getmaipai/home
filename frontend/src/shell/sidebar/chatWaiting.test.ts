import { describe, expect, test } from "bun:test";
import { chatCountProps, waitingConversationCount } from "./chatWaiting";
import type { CodeSession } from "@/apps/code/codeApi";

const s = (id: string, over: Partial<CodeSession> = {}): CodeSession => ({ id, title: id, repo: { kind: "none", base_branch: "m", work_branch: "w" }, mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T00:00:00Z", ...over });

describe("rail count", () => {
  test("counts conversations that wait, a parent once however many children wait", () => {
    const list = [s("a", { state: "needs_you" }), s("p"), s("c1", { parent_session_id: "p", state: "needs_you" }), s("c2", { parent_session_id: "p", state: "needs_you" }), s("x", { state: "done" }), s("z", { state: "needs_you", archived_at: "2026-12-24T00:00:00Z" })];
    expect(waitingConversationCount(list)).toBe(2);
  });
  test("nothing waiting shows no count", () => { expect(waitingConversationCount([s("a")])).toBe(0); expect(chatCountProps(0)).toBeUndefined(); expect(chatCountProps(3)?.count).toBe("3"); });
});
