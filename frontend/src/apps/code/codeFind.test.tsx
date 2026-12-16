// W2-D: Command F finds in a Code session the way it does in Chat. The kit Thread's find box draws it, so
// the count is every occurrence across the transcript and Escape only closes the box. Written first; fails until the code exists.
import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { type CodeMessage, type CodeSession, type CodeTier, type TreeEntry } from "./codeApi";

afterEach(() => cleanup());

const session: CodeSession = {
  id: "csess-find", title: "Tidy the garden notes", repo: { kind: "none", base_branch: "main", work_branch: "code/find" },
  mode: "ask", state: "working", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z",
};

// "backup" four times across two messages: two occurrences in each, so a count of messages and a count of hits cannot be confused.
const messages: readonly CodeMessage[] = [
  { id: "m1", seq: 1, role: "user", parts: [{ type: "text", text: "Please backup the garden photos and backup the soil notes." }], created_at: "2026-12-15T10:00:00Z" },
  { id: "m2", seq: 2, role: "agent", parts: [{ type: "text", text: "I will backup that list. Backup is done." }], created_at: "2026-12-15T10:00:05Z" },
];

function threadProps(onStop: () => void): { state: CodeThreadState; messages: readonly CodeMessage[]; tiers: readonly CodeTier[]; onTier: (tier: CodeTier) => void; onSend: (text: string) => Promise<void>; onStop: () => void; tree: readonly TreeEntry[] } {
  return {
    state: {
      session, context: undefined, statusLine: "Working on the notes", busy: true, stage: { label: "Running commands", elapsed: "4s" }, held: [], queued: [], failure: null,
      onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {},
    },
    messages, tiers: ["standard"], onTier: () => {}, onSend: async () => {}, onStop, tree: [],
  };
}

function renderThread(onStop: () => void) {
  return renderWithQueryClient(<MemoryRouter><CodeThread {...threadProps(onStop)} /></MemoryRouter>);
}

const findBox = (container: HTMLElement) => container.querySelector('[data-slot="aui_thread-find"]');
const findStatus = (container: HTMLElement) => container.querySelector('[data-slot="aui_thread-find-status"]')?.textContent ?? "";

test("Command F in a Code session opens the find box", async () => {
  const view = renderThread(() => {});
  await waitFor(() => expect(findBox(view.container)).toBeNull());
  const event = new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true, cancelable: true });
  act(() => { document.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
  await waitFor(() => expect(findBox(view.container)).not.toBeNull());
  const input = findBox(view.container)!.querySelector("input") as HTMLInputElement;
  expect(input.getAttribute("aria-label")).toBe("Find in conversation");
});

test("a word appearing four times in two messages reports 4 hits", async () => {
  const view = renderThread(() => {});
  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true })); });
  const input = await waitFor(() => findBox(view.container)!.querySelector("input") as HTMLInputElement);
  fireEvent.change(input, { target: { value: "backup" } });
  await waitFor(() => expect(view.container.textContent).toContain("4 matches"));
  expect(findStatus(view.container)).toBe("Match 1 of 4");
  fireEvent.click(view.getByRole("button", { name: "Next match" }));
  expect(findStatus(view.container)).toBe("Match 2 of 4");
});

test("Escape closes the find box and does not stop a running turn", async () => {
  const onStop = mock(() => {});
  const view = renderThread(onStop);
  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true, cancelable: true })); });
  await waitFor(() => expect(findBox(view.container)).not.toBeNull());
  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  await waitFor(() => expect(findBox(view.container)).toBeNull());
  expect(onStop).toHaveBeenCalledTimes(0);
  expect(view.container.textContent).toContain("Working on the notes");
});