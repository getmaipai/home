// Thread body gaps S5, S7, S8, S9, S13: what the live Code thread draws for the activity line, command notices, unknown parts, compaction and a timed-out ask.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, waitFor as baseWait, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { parseSessionFrames } from "./codeSessionStore";
import { type CodeMessage, type CodePart, type CodeSession } from "./codeApi";

// The first thread drawn in a process loads its parts lazily, so waits are longer than the default second.
const waitFor = <T,>(fn: () => T | Promise<T>) => baseWait(fn, { timeout: 5000 });
afterEach(() => cleanup());

const session: CodeSession = {
  id: "csess-body", title: "Tidy the notes", repo: { kind: "none", base_branch: "main", work_branch: "code/body" },
  mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T10:00:00Z",
};
const msg = (seq: number, parts: CodePart[], role: CodeMessage["role"] = "agent"): CodeMessage => ({ id: `m${seq}`, seq, role, parts, created_at: "2026-12-25T10:00:00Z" });

function render(messages: readonly CodeMessage[], extra: Partial<CodeThreadState> = {}) {
  const state: CodeThreadState = {
    session, context: undefined, statusLine: "Idle", busy: false, stage: null, held: [], queued: [], failure: null,
    onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {}, ...extra,
  };
  return renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={messages} tiers={["standard"]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter>);
}

test("S5 the activity line sits quietly under the thread", async () => {
  const view = render([msg(1, [{ type: "text", text: "Done." }])], { activity: "12 turns, 48k tokens, 6 min · Active 3 min ago" });
  await waitFor(() => expect(view.getByText("12 turns, 48k tokens, 6 min · Active 3 min ago")).toBeTruthy());
});

test("S7 a compact result shows as a quiet line, and a failure shows its own line", async () => {
  let ok = true;
  const view = render([msg(1, [{ type: "text", text: "Hi." }])], { onCompact: async () => { if (!ok) throw new Error("no"); return "Compacting this conversation now."; } });
  act(() => { window.dispatchEvent(new CustomEvent("maipai:compact-session", { detail: { sessionId: "csess-body" } })); });
  await waitFor(() => expect(view.getByText("Compacting this conversation now.")).toBeTruthy());
  ok = false;
  act(() => { window.dispatchEvent(new CustomEvent("maipai:compact-session", { detail: { sessionId: "csess-body" } })); });
  await waitFor(() => expect(view.getByText(/could not be compacted/)).toBeTruthy());
});

test("S7 a compact asked for another session is ignored", async () => {
  const view = render([msg(1, [{ type: "text", text: "Hi." }])], { onCompact: async () => "Compacting this conversation now." });
  act(() => { window.dispatchEvent(new CustomEvent("maipai:compact-session", { detail: { sessionId: "csess-other" } })); });
  await new Promise((r) => setTimeout(r, 50));
  expect(view.queryByText("Compacting this conversation now.")).toBeNull();
});

test("S9 a compaction part is its own quiet line with the summary one click away", async () => {
  const view = render([msg(1, [{ type: "tool", tool: "read", status: "done", summary: "a.txt" }, { type: "compaction", label: "x", text: "We fixed the sensor and left two notes.", keep_from_seq: 1 }, { type: "tool", tool: "read", status: "done", summary: "b.txt" }])]);
  await waitFor(() => expect(view.getByText("Conversation compacted")).toBeTruthy());
  const row = view.getByText("Conversation compacted").closest("button")!;
  expect(row.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(row);
  await waitFor(() => expect(view.getByText("We fixed the sensor and left two notes.")).toBeTruthy());
});

test("S8 an unknown part kind is a collapsed Details row with its kind, and does not crash", async () => {
  const part = { type: "mystery_kind", note: "later" } as unknown as CodePart;
  const view = render([msg(1, [{ type: "text", text: "Before." }, part])]);
  await waitFor(() => expect(view.getByText("Details: mystery kind")).toBeTruthy());
  expect(view.getByText("Details: mystery kind").closest("button")?.getAttribute("aria-expanded")).toBe("false");
  await waitFor(() => expect(view.getByText("Before.")).toBeTruthy());
});

test("S8 usage parts stay out of the thread", async () => {
  const view = render([msg(1, [{ type: "text", text: "Fine." }, { type: "usage", input: 1, output: 2 }])]);
  await waitFor(() => expect(view.getByText("Fine.")).toBeTruthy());
  expect(view.queryByText(/Details:/)).toBeNull();
});

test("S8 a stream frame of a new type that carries a message is kept, and one with no message asks for a refresh", () => {
  const message = { id: "m9", seq: 9, role: "agent", parts: [], created_at: "2026-12-25T10:00:00Z" };
  const out = parseSessionFrames("", `${JSON.stringify({ type: "coding_note", seq: 9, data: message })}\n${JSON.stringify({ type: "coding_status" })}\nnot json\n`);
  expect(out.frames).toHaveLength(2);
  expect(out.frames[0]).toMatchObject({ type: "coding_message", seq: 9 });
  expect(out.frames[1]).toMatchObject({ type: "heartbeat" });
});

const approval = (extra: Record<string, unknown>) => msg(1, [{ type: "approval", request_id: "creq-1", effect: "command", ...extra } as unknown as CodePart]);

test("S13 a timed-out ask says nobody answered, and a real no still says you said no", async () => {
  const timed = render([approval({ status: "denied", answer: "timed_out" })]);
  await waitFor(() => expect(timed.getByText("Timed out, nobody answered")).toBeTruthy());
  cleanup();
  const status = render([approval({ status: "timed_out" })]);
  await waitFor(() => expect(status.getByText("Timed out, nobody answered")).toBeTruthy());
  cleanup();
  const no = render([approval({ status: "denied" })]);
  await waitFor(() => expect(no.getByText("You said no")).toBeTruthy());
  expect(no.queryByText("Timed out, nobody answered")).toBeNull();
});

test("a plan line reads at the thread's own size, in the UI face", async () => {
  const view = render([msg(1, [{ type: "text", text: "Looking." }, { type: "plan", items: [{ text: "a", done: true }, { text: "b", done: false }] }])]);
  const line = await waitFor(() => view.getByText("Plan updated: 1 of 2 steps done."));
  expect(line.closest("[data-slot=tool-fallback-trigger]")?.getAttribute("data-variant")).toBe("row");
  expect(line.className).not.toContain("font-mono");
});
