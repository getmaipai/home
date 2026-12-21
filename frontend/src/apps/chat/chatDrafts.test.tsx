import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, renderHook } from "@testing-library/react";
import { clearChatDrafts, useChatDraft } from "./chatDrafts";

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const mount = (personId: string | undefined, key: string | undefined, text: string, setText: (text: string) => void) =>
  renderHook((props: { text: string; key: string | undefined }) => useChatDraft(personId, props.key, props.text, setText), { initialProps: { text, key } });

test("a draft comes back for the same person and chat only", () => {
  const first = mount("p1", "chat-a", "", () => {});
  first.rerender({ text: "half a thought", key: "chat-a" });
  cleanup();
  const restore = mock(() => {});
  mount("p1", "chat-a", "", restore);
  expect(restore).toHaveBeenCalledWith("half a thought");
  const other = mock(() => {});
  mount("p2", "chat-a", "", other);
  mount("p1", "chat-b", "", other);
  expect(other).not.toHaveBeenCalled();
});

test("switching chats never copies a draft across", () => {
  const set = mock(() => {});
  const view = mount("p1", "chat-a", "", set);
  view.rerender({ text: "for a", key: "chat-a" });
  view.rerender({ text: "for a", key: "chat-b" });
  view.rerender({ text: "", key: "chat-b" });
  cleanup();
  const restore = mock(() => {});
  mount("p1", "chat-a", "", restore);
  expect(restore).toHaveBeenCalledWith("for a");
  const none = mock(() => {});
  mount("p1", "chat-b", "", none);
  expect(none).not.toHaveBeenCalled();
});

test("sending empties the draft and clearing removes everyone's", () => {
  const view = mount("p1", "chat-a", "", () => {});
  view.rerender({ text: "hello", key: "chat-a" });
  view.rerender({ text: "", key: "chat-a" });
  cleanup();
  const restore = mock(() => {});
  mount("p1", "chat-a", "", restore);
  expect(restore).not.toHaveBeenCalled();
  localStorage.setItem("unrelated", "keep");
  const again = mount("p1", "chat-a", "", () => {});
  again.rerender({ text: "secret", key: "chat-a" });
  cleanup();
  clearChatDrafts();
  mount("p1", "chat-a", "", restore);
  expect(restore).not.toHaveBeenCalled();
  expect(localStorage.getItem("unrelated")).toBe("keep");
});
