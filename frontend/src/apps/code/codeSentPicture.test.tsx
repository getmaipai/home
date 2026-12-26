// S12: in the live coding thread, a picture the person sent shows in their message, and the composer's chip previews a picture before it is sent.
import { afterEach, expect, test } from "bun:test";
import { cleanup, waitFor as baseWait } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { rememberSentFiles, resetSentFiles } from "./codeSentFiles";
import type { CodeMessage, CodeSession } from "./codeApi";

const waitFor = <T,>(fn: () => T | Promise<T>) => baseWait(fn, { timeout: 5000 });
afterEach(() => { cleanup(); resetSentFiles(); });

const session: CodeSession = { id: "csess-pic", title: "Look at a picture", repo: { kind: "none", base_branch: "main", work_branch: "code/pic" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T10:00:00Z" };
const at = "2026-12-25T10:00:00Z";
const messages: CodeMessage[] = [
  { id: "m1", seq: 1, role: "user", created_at: at, parts: [{ type: "text", text: "Please look at the files I added." }] },
  { id: "m2", seq: 2, role: "agent", created_at: at, parts: [{ type: "text", text: "It is a red square." }] },
];

test("the picture that was sent shows in the sent message", async () => {
  rememberSentFiles("csess-pic", "Please look at the files I added.", [{ name: "pic.png", contentType: "image/png", src: "data:image/png;base64,iVBORw0KGgo=" }]);
  const state: CodeThreadState = { session, context: undefined, statusLine: "Idle", busy: false, stage: null, held: [], queued: [], failure: null, onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {} };
  const view = renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={messages} tiers={["standard"]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter>);
  await waitFor(() => expect(view.getByText("It is a red square.")).toBeTruthy());
  // The kit draws one tile per attachment in the user message's attachment row (a thumbnail once the browser has loaded the picture).
  await waitFor(() => expect(view.container.querySelector(".aui-user-message-attachments-end")?.children.length).toBe(1));
});
