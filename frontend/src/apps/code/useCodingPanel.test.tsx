import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { useCodingPanel } from "./useCodingPanel";
import { codeApi } from "./codeApi";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const session = { id: "csess-abc123", title: "Fix the thermostat", repo: { kind: "none" as const, base_branch: "main", work_branch: "code/x" }, mode: "ask" as const, state: "idle" as const, tier: "standard" as const, changes: { files: 1, additions: 1, deletions: 0 }, last_activity_at: "2026-11-21T10:00:00.000Z", checkpoints: [{ id: "cchk-undo1", at: "2026-11-21T10:00:00.000Z", label: "Edit file", files: ["src/a.ts"] }] };
const real = { view: codeApi.view, context: codeApi.context, changes: codeApi.changes, undo: codeApi.undo, undoPreview: codeApi.undoPreview, events: codeApi.events };
const undo = mock(async () => ({ ok: true }));

function Host() {
  const panel = useCodingPanel(session.id);
  if (!panel.session) return null;
  return <><div>{panel.tabs.map((tab) => <span key={tab.id}>{tab.id}:{tab.label}</span>)}</div>{panel.tabs[0]?.content}</>;
}

test("the coding panel hook owns its tabs and undo without Code screen providers", async () => {
  codeApi.view = mock(async () => ({ session, messages: [], waiting: null, requests: [], queued_messages: [], terminal_allowed: false } as never)) as never;
  codeApi.context = mock(async () => ({ used_tokens: 1, window_tokens: 2, source: "engine", model_name: "Coder" })) as never;
  codeApi.changes = mock(async () => ({ available: true, files: [{ path: "src/a.ts", additions: 1, deletions: 0, binary: false }], diff: "diff --git a/src/a.ts b/src/a.ts\n@@ -0,0 +1 @@\n+hello\n", truncated: false })) as never;
  codeApi.undo = undo as never;
  codeApi.events = mock(async () => []) as never;
  codeApi.undoPreview = mock(async () => ({ available: true, files: ["src/kettle.ts"], count: 1 })) as never;
  const { findAllByText, findByText, findByRole, getByText, getByRole } = renderWithQueryClient(<Host />);
  expect((await findAllByText("src/a.ts")).length).toBeGreaterThan(0);
  expect(["changes:Changes", "files:Files", "activity:Activity", "progress:Progress", "notes:Notes"].every((label) => getByText(label))).toBe(true);
  // Undo shows what would change and waits for the person.
  fireEvent.click(getByRole("button", { name: "Undo" }));
  expect(await findByText("src/kettle.ts")).toBeTruthy();
  expect(undo).not.toHaveBeenCalled();
  fireEvent.click(await findByRole("button", { name: "Go back" }));
  await waitFor(() => expect(undo).toHaveBeenCalledWith(session.id, "cchk-undo1"));
});

afterEach(() => {
  cleanup();
  codeApi.view = real.view; codeApi.context = real.context; codeApi.changes = real.changes; codeApi.undo = real.undo; codeApi.undoPreview = real.undoPreview; codeApi.events = real.events;
  undo.mockClear();
});
