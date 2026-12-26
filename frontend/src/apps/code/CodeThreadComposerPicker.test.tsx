// S2 (composer picker in a live coding thread): the one picker (ComposerSlot) mounts in the embedded coding thread and shows the session's own worker, locked.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ChatAgeBandContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { api } from "@/lib/api";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { getPick, resetPickStore, setPick } from "@/shell/composer/composerPick";
import { SessionView } from "./SessionView";

const realFetch = globalThis.fetch;
const realAccess = api.codingAccess;
const realMatch = window.matchMedia;
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 25, 10, minutes)).toISOString();
const session = (extra: Record<string, unknown>) => ({ id: "csess-p1", title: "Fix the footer", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 1, additions: 1, deletions: 1 }, last_activity_at: at(20), created_at: at(0), ...extra });
const messages = [{ id: "m1", seq: 1, role: "user", created_at: at(11), parts: [{ type: "text", text: "Fix it." }] }, { id: "m2", seq: 2, role: "agent", created_at: at(12), parts: [{ type: "text", text: "Done." }] }];
function serve(extra: Record<string, unknown>) {
  const row = session(extra);
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages, has_earlier: false }));
    if (path.endsWith("/messages")) return Promise.resolve(Response.json(messages));
    if (path.endsWith("/api/code/sessions/csess-p1")) return Promise.resolve(Response.json({ session: row, waiting: null, requests: [], queued_messages: [], queued: [], runs_on: { computer: "Studio", branch: "code/x" } }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([row]));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (path.includes("/workers/")) return Promise.resolve(new Response("{}", { status: 404 }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
}
const mount = () => renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a" } as never}><ChatAgeBandContext.Provider value="adult"><MemoryRouter><SessionView id="csess-p1" embedded /></MemoryRouter></ChatAgeBandContext.Provider></WakeWordPersonContext.Provider>);

beforeEach(() => { resetPickStore(); localStorage.clear(); setChatWorkspace("csess-p1", "conv-p1"); api.codingAccess = (async () => ({ allowed: true, can_create: true })) as never; window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as never; });
afterEach(() => { cleanup(); setChatWorkspace(null); resetPickStore(); api.codingAccess = realAccess; window.matchMedia = realMatch; globalThis.fetch = realFetch; });

describe("the composer picker in a live coding thread (desktop)", () => {
  test("the picker mounts in the thread's composer and shows the session's own worker", async () => {
    serve({ agent_kind: "codex", model: "gpt-6-luna", effort: "medium" });
    const view = mount();
    const button = await view.findByRole("button", { name: /^Who answers/ });
    await waitFor(() => expect(button.getAttribute("aria-label")).toContain("Codex"));
    expect(getPick().choice).toMatchObject({ kind: "code", agent: "codex" });
  });
  test("a session that has started keeps its worker fixed; the sheet says so", async () => {
    serve({ agent_kind: "claude_code", model: "sonnet-5.5", effort: "high" });
    const view = mount();
    const button = await view.findByRole("button", { name: /^Who answers/ });
    await waitFor(() => expect(button.getAttribute("aria-label")).toContain("Claude Code"));
    fireEvent.click(button);
    await waitFor(() => expect(view.getByLabelText(/This session stays with Claude Code/)).toBeTruthy());
  });
});

describe("the send in a live coding thread carries the pick (S1)", () => {
  test("a model and effort picked in the composer reach the session's choice route before the message", async () => {
    serve({ agent_kind: "codex", model: "gpt-6-luna", effort: "medium" });
    const calls: string[] = [];
    const base = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (init?.method === "PUT" && path.endsWith("/workers/codex/sessions/csess-p1/choice")) { calls.push(`PUT ${init.body}`); return Promise.resolve(Response.json({ model: "gpt-6-luna", effort: "high" })); }
      if (init?.method === "POST" && path.endsWith("/api/code/sessions/csess-p1/messages")) { calls.push("POST"); return Promise.resolve(Response.json({ turn_id: "t1" })); }
      return (base as typeof fetch)(input, init);
    }) as unknown as typeof fetch;
    const view = mount();
    await waitFor(() => expect(getPick().choice).toMatchObject({ kind: "code", agent: "codex" }));
    setPick({ choice: { kind: "code", agent: "codex", model: "gpt-6-luna", effort: "high" } });
    const box = await view.findByRole("textbox");
    fireEvent.change(box, { target: { value: "Go on." } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(calls).toEqual(['PUT {"effort":"high"}', "POST"]));
  });
});
