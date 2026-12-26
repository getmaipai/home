// I4: the microphone (dictate) button is in every composer. The coding chat used to draw it only once the hub reported speech-to-text installed,
// so a hub without the engine showed no mic there while the plain chat still showed it. Now it is always drawn; a click on an uninstalled hub
// explains the one-time download instead of opening a socket (the same gating as the plain chat).
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "@/apps/code/CodeThread";
import type { CodeSession, CodeTier, TreeEntry } from "@/apps/code/codeApi";
import { api } from "@/lib/api";

const savedStatus = api.sttStatus;
afterEach(() => { cleanup(); api.sttStatus = savedStatus; });

const session: CodeSession = { id: "csess-i4", title: "Task", repo: { kind: "none", base_branch: "main", work_branch: "code/task" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
function state(): CodeThreadState { return { session, context: { used_tokens: 5, window_tokens: 20, source: "engine", model_name: "Coder" }, statusLine: "Ready", busy: false, stage: null, held: [], queued: [], failure: null, onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {} }; }
function renderThread() { return renderWithQueryClient(<MemoryRouter><CodeThread state={state()} messages={[]} tiers={["standard"] as CodeTier[]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[] as TreeEntry[]} /></MemoryRouter>); }

test("i4: the coding composer shows the dictate button even when speech-to-text is not installed yet", async () => {
  api.sttStatus = mock(async () => ({ installed: false })) as never;
  const view = renderThread();
  await waitFor(() => expect(api.sttStatus).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(view.queryByRole("button", { name: "Start voice input" })).not.toBeNull();
});

test("i4: the coding composer shows the dictate button when speech-to-text is installed", async () => {
  api.sttStatus = mock(async () => ({ installed: true })) as never;
  const view = renderThread();
  await waitFor(() => expect(view.queryByRole("button", { name: "Start voice input" })).not.toBeNull());
  fireEvent.click(view.getByRole("button", { name: "Start voice input" }));
});
