import { describe, expect, test } from "bun:test";
import { findChatSession, childStatesOf } from "@/apps/chat/useCompanionHeader";

describe("findChatSession", () => {
  const sessions = [{ id: "a", state: "working" }, { id: "b", state: "needs_you" }];
  test("is this chat's own session only", () => expect(findChatSession(sessions, "b")).toEqual({ state: "needs_you" }));
  test("a chat with no coding session has none, whatever else is waiting", () => {
    expect(findChatSession(sessions, null)).toBeNull();
    expect(findChatSession(sessions, undefined)).toBeNull();
    expect(findChatSession(sessions, "zzz")).toBeNull();
  });
});

test("childStatesOf lists only this session's helpers", () => {
  const rows = [{ id: "p", state: "working" }, { id: "c1", state: "needs_you", parent_session_id: "p" }, { id: "x", state: "failed", parent_session_id: "other" }];
  expect(childStatesOf(rows, "p")).toEqual(["needs_you"]);
  expect(childStatesOf(rows, null)).toEqual([]);
});
