// THREAD-REACH-01: the real chat page, opened on a conversation tied to a coding session, draws the session's parts with the kit
// Elements (tool burst, inline diff, Project attached line), and none of the old workspace status cards sit over it.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { IncognitoProvider } from "@/shell/incognitoContext";
import type { Roster } from "@/lib/api";

const realFetch = globalThis.fetch;
const person = { id: "person-sage", display_name: "Sage", nickname: null, role: "owner", avatar_seed: "s", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1:0:t", hasSecret: true, age_band: "adult", controls: null } as unknown as Roster;
const session = { id: "csess-r1", title: "Fix the footer", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 1, additions: 1, deletions: 1 }, last_activity_at: "2026-12-25T10:00:00.000Z" };
const messages = [
  { id: "m0", seq: 1, role: "system", created_at: "2026-12-25T10:10:00.000Z", parts: [{ type: "notice", text: "handed over" }] },
  { id: "m2", seq: 2, role: "agent", created_at: "2026-12-25T10:12:00.000Z", parts: [
    { type: "tool", tool: "read", status: "done", summary: "a.ts" },
    { type: "tool", tool: "command", status: "done", summary: "bun test", exit_code: 0, output: "" },
    { type: "tool", tool: "file_write", status: "done", summary: "src/Footer.tsx", output: "@@ -1 +1 @@\n-a\n+b" },
  ] },
];
const json = (data: unknown) => Promise.resolve(Response.json(data));

beforeEach(() => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/api/settings/coding-access")) return json({ allowed: true, can_create: true });
    if (path.endsWith("/api/conversations/conv-r1")) return json({ id: "conv-r1", surface: "chat", status: "open", title: "Fix the footer", coding_session_id: "csess-r1", created_at: "2026-12-25T10:00:00.000Z", updated_at: "2026-12-25T10:12:00.000Z" });
    if (path.includes("/api/conversations/conv-r1/turns")) return json(path.includes("limit") ? { turns: [], next_cursor: null } : []);
    if (path.includes("/api/conversations")) return json([]);
    if (path.includes("/api/code/sessions/csess-r1/messages")) return json(path.includes("/page") ? { messages, has_earlier: false } : messages);
    if (path.endsWith("/api/code/sessions/csess-r1")) return json({ session, waiting: null, requests: [], queued_messages: [], queued: [], runs_on: { computer: "Studio", branch: "code/x" } });
    if (path.endsWith("/api/code/sessions")) return json([session]);
    if (path.endsWith("/api/jobs")) return json([{ id: "code:csess-r1", kind: "coding_session", state: "waiting_for_you", startedBy: "person-sage", forPerson: "person-sage", title: "Fix the footer", actions: ["stop", "open"] }]);
    if (path.endsWith("/tiers")) return json({ tiers: ["standard"], last: "standard" });
    return json({});
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("THREAD-REACH-01", () => {
  test("a conversation tied to a coding session shows a tool burst, an inline diff and the Project attached line, and no old status cards", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider>
        <MemoryRouter initialEntries={["/chat?conversation=conv-r1"]}><ChatPage person={person} /></MemoryRouter>
      </TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>,
    );
    await waitFor(() => expect(view.container.querySelector('[data-slot="tool-group-burst"]')).toBeTruthy(), { timeout: 5000 });
    expect(view.container.querySelector('[data-slot="inline-diff"]')).toBeTruthy();
    expect(view.container.querySelector('[data-slot="code-project-attached"]')).toBeTruthy();
    // The thread sits in a height-bound body (so the composer stays on screen) .
    expect(view.container.querySelector('[data-slot="code-thread-body"]')).toBeTruthy();
    expect(view.container.querySelector('[data-slot="task-card"][data-state="waiting"]')).toBeNull();
    for (const word of ["Running elsewhere", "Stop all"]) expect(view.container.textContent).not.toContain(word);
  });
});
