// B8: what was sent with a message is still on it after a reload, from the transcript alone (no remembered blobs).
import { afterEach, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { rememberSentFiles, resetSentFiles } from "./codeSentFiles";
import type { CodeMessage, CodeSession } from "./codeApi";

afterEach(() => { cleanup(); resetSentFiles(); });

const session: CodeSession = { id: "csess-att", title: "Files", repo: { kind: "none", base_branch: "main", work_branch: "code/att" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T10:00:00Z" };
const at = "2026-12-25T10:00:00Z";
const messages: CodeMessage[] = [
  { id: "m1", seq: 1, role: "user", created_at: at, parts: [{ type: "text", text: "Read these." }, { type: "attachment", kind: "file", name: "notes.md", path: "uploads/notes.md", sent_to: null }, { type: "attachment", kind: "image", name: "pic.png", mime: "image/png", bytes: 8, sent_to: "Anthropic" }] },
  { id: "m2", seq: 2, role: "agent", created_at: at, parts: [{ type: "text", text: "Read both." }] },
];
const state: CodeThreadState = { session, context: undefined, statusLine: "Idle", busy: false, stage: null, held: [], queued: [], failure: null, onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {} };
const draw = () => renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={messages} tiers={["standard"]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter>);
const tiles = (el: HTMLElement) => el.querySelector(".aui-user-message-attachments-end")?.children.length;

test("a reloaded message still shows the files and pictures sent with it", async () => {
  const view = draw();
  await waitFor(() => expect(tiles(view.container)).toBe(2), { timeout: 5000 });
});

test("a picture still remembered in this page replaces its tile and keeps the other files", async () => {
  rememberSentFiles("csess-att", "Read these.", [{ name: "pic.png", contentType: "image/png", src: "data:image/png;base64,iVBORw0KGgo=" }]);
  const view = draw();
  await waitFor(() => expect(tiles(view.container)).toBe(2), { timeout: 5000 });
});
