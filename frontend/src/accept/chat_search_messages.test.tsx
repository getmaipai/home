// CHAT-19: the chat history search box finds messages as well as titles, shows the match
// highlighted with the chat's title and date, and a click opens that chat at the message.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ChatSearchResults } from "@/shell/chatSearch/ChatSearchResults";
import { api } from "@/lib/api";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

const original = api.searchChats;
afterEach(() => { cleanup(); api.searchChats = original; });

const page = (n: number, next: number | null, from = 0) => ({
  chats: [],
  messages: Array.from({ length: n }, (_, k) => k + from).map((i) => ({
    conversation_id: `conv-${i}`, conversation_title: i === 0 ? "Dinner plans" : null, archived: i === 1, turn_id: `turn-${i}`, message_id: `turn-${i}-user`, speaker: "user" as const,
    created_at: "2026-12-20T10:00:00.000Z", snippet: [{ text: "where can we book a ", match: false }, { text: "Lisbon", match: true }, { text: " hotel", match: false }],
  })),
  next_offset: next,
});

test("results show the chat title, the date and the highlighted match, and a click opens the message", async () => {
  api.searchChats = mock(async () => page(2, null)) as never;
  const opened: Array<[string, string]> = [];
  const view = renderWithQueryClient(<ChatSearchResults query="lisbon" debounceMs={0} onOpen={(conversationId, messageId) => opened.push([conversationId, messageId])} />);
  await view.findByText("Dinner plans");
  const marks = view.container.querySelectorAll("mark");
  expect(marks.length).toBe(2);
  expect(marks[0]!.textContent).toBe("Lisbon");
  expect(view.getByText("Archived")).toBeTruthy();
  expect(view.container.textContent).toContain("2026");
  fireEvent.click(view.getByText("Dinner plans"));
  expect(opened).toEqual([["conv-0", "turn-0-user"]]);
});

test("a query under two characters searches nothing, and no matches says so", async () => {
  const search = mock(async () => page(0, null));
  api.searchChats = search as never;
  const short = renderWithQueryClient(<ChatSearchResults query="a" debounceMs={0} onOpen={() => {}} />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(search).not.toHaveBeenCalled();
  short.unmount();
  const none = renderWithQueryClient(<ChatSearchResults query="zzzz" debounceMs={0} onOpen={() => {}} />);
  await none.findByText("No messages match.");
});

test("a full page offers more, and more loads the next page", async () => {
  const search = mock(async (_q: string, offset?: number) => offset ? page(1, null, 2) : page(2, 2));
  api.searchChats = search as never;
  const view = renderWithQueryClient(<ChatSearchResults query="lisbon" debounceMs={0} onOpen={() => {}} />);
  const more = await view.findByText("Show more");
  fireEvent.click(more);
  await waitFor(() => expect(view.container.querySelectorAll("mark").length).toBe(3));
  expect(search).toHaveBeenLastCalledWith("lisbon", 2);
  expect(view.queryByText("Show more")).toBeNull();
});

test("a result jump waits for its message, then is used up once", async () => {
  const { requestMessageJump, pendingMessageJump, clearMessageJump } = await import("@/apps/chat/chatSearchJump");
  requestMessageJump("turn-9-reply", 1000);
  expect(pendingMessageJump(2000)).toBe("turn-9-reply");
  expect(pendingMessageJump(1000 + 9000)).toBeNull();
  requestMessageJump("turn-9-reply");
  clearMessageJump();
  expect(pendingMessageJump()).toBeNull();
});
