import { beforeEach, expect, test } from "bun:test";
import { chatDraftKey, clearChatDrafts, clearPersonChatDrafts, syncDraftSession } from "./chatDrafts";

beforeEach(() => localStorage.clear());

test("keys carry the person id so one person's draft is never B's key", () => {
  expect(chatDraftKey("a", "chat-1")).not.toBe(chatDraftKey("b", "chat-1"));
  expect(chatDraftKey("a", "chat-1")).toContain("a");
});

test("sign-out of A clears A's drafts and keeps B's", () => {
  localStorage.setItem(chatDraftKey("a", "c1"), "A text");
  localStorage.setItem(chatDraftKey("b", "c1"), "B text");
  clearPersonChatDrafts("a");
  expect(localStorage.getItem(chatDraftKey("a", "c1"))).toBeNull();
  expect(localStorage.getItem(chatDraftKey("b", "c1"))).toBe("B text");
});

test("legacy un-namespaced draft keys are removed", () => {
  localStorage.setItem("maipai.draft.chat-1", "old");
  localStorage.setItem("maipai.draft.a.chat-1", "older namespaced");
  localStorage.setItem("unrelated", "keep");
  syncDraftSession("a");
  expect(localStorage.getItem("maipai.draft.chat-1")).toBeNull();
  expect(localStorage.getItem("maipai.draft.a.chat-1")).toBeNull();
  expect(localStorage.getItem("unrelated")).toBe("keep");
});

test("a session change to another person clears the previous person's drafts", () => {
  syncDraftSession("a");
  localStorage.setItem(chatDraftKey("a", "c1"), "A text");
  syncDraftSession("b");
  expect(localStorage.getItem(chatDraftKey("a", "c1"))).toBeNull();
});

test("the same person after a reload keeps the draft", () => {
  syncDraftSession("a");
  localStorage.setItem(chatDraftKey("a", "c1"), "A text");
  syncDraftSession("a");
  expect(localStorage.getItem(chatDraftKey("a", "c1"))).toBe("A text");
});

test("clearing everything leaves other entries alone", () => {
  syncDraftSession("a");
  localStorage.setItem(chatDraftKey("a", "c1"), "x");
  localStorage.setItem("unrelated", "keep");
  clearChatDrafts();
  expect(localStorage.getItem(chatDraftKey("a", "c1"))).toBeNull();
  expect(localStorage.getItem("unrelated")).toBe("keep");
});
