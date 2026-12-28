// P2-T10-W2: thread meters read the outside agent's own context_meter, and draw nothing when it is null.
import { afterEach, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { MemoryRouter } from "react-router-dom";
import { ChatWorkspaceControls } from "@/shell/ChatWorkspaceControls";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { threadContext } from "./threadContext";
import type { CodeContext, CodeView } from "./codeApi";

const hub: CodeContext = { used_tokens: 10, window_tokens: null, source: "estimate" };
const view = (agent_kind: string, context_meter: { used: number; size: number } | null) => ({ session: { agent_kind }, context_meter }) as unknown as Pick<CodeView, "session" | "context_meter">;
const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); setChatWorkspace(null); globalThis.fetch = realFetch; });

test("an outside agent's meter is its own report", () => {
  expect(threadContext(view("codex", { used: 5000, size: 100000 }), hub)).toEqual({ used_tokens: 5000, window_tokens: 100000, source: "engine" });
});

test("an outside agent that reported nothing has no meter", () => {
  expect(threadContext(view("claude_code", null), hub)).toBeUndefined();
});

test("the local coder keeps the hub's figures", () => {
  expect(threadContext(view("local", null), hub)).toBe(hub);
});

test("the pane's context ring draws the reported window", async () => {
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/api/code/sessions/csess-m")) return Promise.resolve(Response.json({ session: { id: "csess-m", title: "Meter", agent_kind: "codex", mode: "ask", state: "idle", tier: "standard", repo: { kind: "none", base_branch: "main", work_branch: "code/m" }, changes: { files: 0, additions: 0, deletions: 0 } }, requests: [], context_meter: { used: 52000, size: 100000 } }));
    if (path.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready: true, reason: "ready" }));
    if (path.endsWith("/context")) return Promise.resolve(Response.json(hub));
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as unknown as typeof fetch;
  setChatWorkspace("csess-m", "conv-m");
  const screen = renderWithQueryClient(<MemoryRouter><ChatWorkspaceControls /></MemoryRouter>);
  await screen.findByText("52%");
});
