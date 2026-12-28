// CODE-REWIND-03 (docs/design/code-rewind-fork-2026-12-26.md): the screens for rewind and fork in a coding chat. API mocked.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { readDraft } from "@/apps/chat/draftStore";
import { cleanup, fireEvent, waitFor as baseWait, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "@/apps/code/CodeThread";
import type { CodeMessage, CodePart, CodeSession } from "@/apps/code/codeApi";
import { rewindApi } from "@/apps/code/codeRewindApi";
import { ApiError } from "@/lib/api";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";

const waitFor = <T,>(fn: () => T | Promise<T>) => baseWait(fn, { timeout: 5000 });
const original = { ...rewindApi };
beforeEach(() => { window.history.replaceState({}, "", "/"); });
afterEach(() => { cleanup(); Object.assign(rewindApi, original); });

const session: CodeSession = {
  id: "csess-rw", title: "Tidy the notes", repo: { kind: "none", base_branch: "main", work_branch: "code/rw" },
  mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-26T10:00:00Z",
};
const msg = (seq: number, parts: CodePart[], role: CodeMessage["role"] = "agent"): CodeMessage => ({ id: `m${seq}`, seq, role, parts, created_at: "2026-12-26T10:00:00Z" });
const thread = [msg(1, [{ type: "text", text: "Rename the notes folder." }], "user"), msg(2, [{ type: "text", text: "Renamed it." }])];
const Where = () => { const l = useLocation(); return <output data-testid="route">{l.pathname}</output>; };

function render(messages: readonly CodeMessage[], over: Partial<CodeSession> = {}) {
  const s = { ...session, ...over };
  const state: CodeThreadState = {
    session: s, context: undefined, statusLine: "Idle", busy: false, stage: null, held: [], queued: [], failure: null,
    onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {},
  };
  return renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-nova" } as never}><MemoryRouter><Where /><CodeThread state={state} messages={messages} tiers={["standard"]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter></WakeWordPersonContext.Provider>);
}
const names = (n: number) => Array.from({ length: n }, (_, i) => `notes/file-${i + 1}.md`);
const refuse = (status: number, text: string) => new ApiError(text, status);


/** The two actions live in the "..." menu on the person's own message (the first message of the thread), the kit's UserMoreItems slot. */
async function openMenu(view: ReturnType<typeof render>) {
  await waitFor(() => view.getByText("Rename the notes folder."));
  fireEvent.mouseEnter(view.container.querySelector('[data-role="user"]')!); // the person's action bar shows on hover
  const trigger = await waitFor(() => within(view.container.querySelector('[data-role="user"]') as HTMLElement).getByRole("button", { name: "More" }));
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  await waitFor(() => within(document.body).getByRole("menuitem", { name: "Go back to here" }));
  return within(document.body);
}
async function pick(view: ReturnType<typeof render>, name: string) {
  const menu = await openMenu(view);
  const item = await waitFor(() => { const i = menu.getByRole("menuitem", { name }); expect(i.getAttribute("aria-disabled")).not.toBe("true"); return i; });
  fireEvent.click(item);
}
const marker = (extra: Record<string, unknown> = {}) => msg(3, [{ type: "rewind", from_seq: 1, to_seq: 3, checkpoint_id: "cp1", safety_checkpoint_id: "cp9", ...extra } as unknown as CodePart], "system");

test("go back to here asks the hub first, lists the files, with and N more past 20, and confirm posts confirm true once", async () => {
  const preview = mock(async () => ({ files: names(20), count: 23, thread_only: false }));
  const rewind = mock(async (_s: string, _m: string, _c: true) => ({ marker_id: "mk1", prefill: "Rename the notes folder.", safety_checkpoint_id: "cp9" }));
  Object.assign(rewindApi, { preview, rewind });
  const view = render(thread);
  await pick(view, "Go back to here");
  const dialog = await waitFor(() => view.getByRole("dialog"));
  await waitFor(() => within(dialog).getByText("notes/file-1.md"));
  expect(preview).toHaveBeenCalledWith("csess-rw", "m1");
  expect(within(dialog).getByText("notes/file-20.md")).toBeTruthy();
  expect(within(dialog).queryByText("notes/file-21.md")).toBeNull();
  expect(within(dialog).getByText("and 3 more")).toBeTruthy();
  expect(within(dialog).getByText(/The chat and your files go back to how they were before this message/)).toBeTruthy();
  expect(within(dialog).getByText(/You can undo this/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Go back" }));
  await waitFor(() => expect(rewind).toHaveBeenCalledTimes(1));
  expect(rewind).toHaveBeenCalledWith("csess-rw", "m1", true);
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test("a short list has no and N more line", async () => {
  Object.assign(rewindApi, { preview: async () => ({ files: names(2), count: 2, thread_only: false }) });
  const view = render(thread);
  await pick(view, "Go back to here");
  const dialog = await waitFor(() => view.getByRole("dialog"));
  await waitFor(() => within(dialog).getByText("notes/file-2.md"));
  expect(within(dialog).queryByText(/and \d+ more/)).toBeNull();
});

test("the marker row has Undo, which posts confirm true for that marker", async () => {
  const undo = mock(async (_s: string, _m: string, _c: true) => ({ marker_id: "mk2" }));
  Object.assign(rewindApi, { undo });
  const view = render([...thread, marker()]);
  await waitFor(() => view.getByText("Rewound to an earlier message. Files and chat went back together."));
  fireEvent.click(view.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(undo).toHaveBeenCalledTimes(1));
  expect(undo).toHaveBeenCalledWith("csess-rw", "m3", true);
});

test("an undone rewind shows no Undo and no rewound turns", async () => {
  const undone = msg(4, [{ type: "rewind", from_seq: 1, to_seq: 3, checkpoint_id: null, safety_checkpoint_id: null, undo_of: "m3" } as unknown as CodePart], "system");
  const view = render([...thread, marker(), undone]);
  await waitFor(() => view.getByText("Rewind undone. The chat and the files are back."));
  expect(view.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(view.queryByText("Rewound")).toBeNull();
});

test("turns the thread went back past carry the kit's Rewound badge until the rewind is undone", async () => {
  const view = render([...thread, marker()]);
  await waitFor(() => expect(view.getAllByText("Rewound")).toHaveLength(2));
  expect(view.getAllByText("Rewound").every((b) => b.closest("[data-slot=badge]") !== null)).toBe(true);
  const quiet = render([msg(1, [{ type: "text", text: "Before." }], "user"), msg(2, [{ type: "text", text: "Fine." }])]);
  await waitFor(() => quiet.getByText("Fine."));
  expect(within(quiet.container).queryByText("Rewound")).toBeNull();
});

test("branch from here confirms, forks once, keeps the prefill as a draft, and opens the new session's address", async () => {
  const fork = mock(async (_s: string, _m: string, _c: true) => ({ session_id: "csess-new", prefill: "Rename the notes folder." }));
  Object.assign(rewindApi, { preview: async () => ({ files: [], count: 0, thread_only: true }), fork });
  const view = render(thread);
  await pick(view, "Branch from here");
  const dialog = await waitFor(() => view.getByRole("dialog"));
  expect(within(dialog).getByText(/This chat stays as it is/)).toBeTruthy();
  expect(within(dialog).getByText(/Ask mode/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Branch" }));
  await waitFor(() => expect(fork).toHaveBeenCalledTimes(1));
  expect(fork).toHaveBeenCalledWith("csess-rw", "m1", true);
  await waitFor(() => expect(view.getByTestId("route").textContent).toBe("/apps/code/csess-new"));
  expect(readDraft("person-nova", "code-csess-new")?.text).toBe("Rename the notes folder.");
});

const refusals: [string, string][] = [
  ["nothing to go back to", "There is no restore point for that message yet, so its files cannot be put back. Wait for the agent to finish, or pick another message."],
  ["files unchanged", "That message's turn changed no files, so the files already match. Pick a later message."],
  ["not supported for this kind of session", "Rewind and fork are not available for a session on your own computer. Open the folder there and use its own history."],
  ["a turn is running", "This chat is still working. Stop it first, then try again."],
];
for (const [name, text] of refusals) {
  test(`refusal, ${name}: the hub's sentence is shown, both actions are disabled, nothing opens`, async () => {
    Object.assign(rewindApi, { preview: async () => { throw refuse(409, text); } });
    const view = render(thread);
    const menu = await openMenu(view);
    await waitFor(() => menu.getByText(text));
    expect(menu.getByRole("menuitem", { name: "Go back to here" }).getAttribute("aria-disabled")).toBe("true");
    expect(menu.getByRole("menuitem", { name: "Branch from here" }).getAttribute("aria-disabled")).toBe("true");
    expect(view.queryByRole("dialog")).toBeNull();
  });
}

test("a refusal when confirming shows the sentence in the dialog and keeps it open", async () => {
  Object.assign(rewindApi, { preview: async () => ({ files: names(1), count: 1, thread_only: false }), rewind: async () => { throw refuse(409, "This chat is still working. Stop it first, then try again."); } });
  const view = render(thread);
  await pick(view, "Go back to here");
  const dialog = await waitFor(() => view.getByRole("dialog"));
  await waitFor(() => within(dialog).getByText("notes/file-1.md"));
  fireEvent.click(within(dialog).getByRole("button", { name: "Go back" }));
  await waitFor(() => within(dialog).getByText("This chat is still working. Stop it first, then try again."));
});

test("the reply's menu no longer carries the two actions, and a person's message in the middle acts on itself", async () => {
  const preview = mock(async () => ({ files: [], count: 0, thread_only: true }));
  Object.assign(rewindApi, { preview });
  const view = render(thread);
  await waitFor(() => view.getByText("Rename the notes folder."));
  const reply = view.getAllByRole("button", { name: "More" }).at(-1)!;
  fireEvent.keyDown(reply, { key: "ArrowDown" });
  await waitFor(() => within(document.body).getByRole("menuitem", { name: "Export as Markdown" }));
  expect(within(document.body).queryByRole("menuitem", { name: "Go back to here" })).toBeNull();
  cleanup();
  const view2 = render(thread);
  await pick(view2, "Branch from here");
  expect(preview).toHaveBeenCalledWith("csess-rw", "m1");
});
