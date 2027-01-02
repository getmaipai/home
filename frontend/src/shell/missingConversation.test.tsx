// W1-MISSCONV: /chat?conversation=<id> for an id that does not exist says so in one line with a way back; it never shows the empty New screen silently.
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
    if (path.endsWith("/api/conversations/conv-gone")) return Promise.resolve(Response.json({ error: "not_found" }, { status: 404 }));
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

describe("W1-MISSCONV", () => {
  test("an unknown conversation id says it is gone in one line and offers a new chat", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider>
        <MemoryRouter initialEntries={["/chat?conversation=conv-gone"]}><ChatPage person={person} /></MemoryRouter>
      </TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>,
    );
    const notice = await waitFor(() => { const el = view.container.querySelector('[data-slot="chat-missing-conversation"]'); if (!el) throw new Error("no notice"); return el; }, { timeout: 5000 });
    expect(notice.textContent).toContain("This chat could not be found.");
    expect([...notice.querySelectorAll("button")].map((b) => b.textContent)).toContain("Start a new chat");
    // PREP-44: only that message; no new-chat screen under it and no header naming another companion.
    expect(view.container.textContent).not.toContain("What are we doing?");
    expect(view.container.querySelector('[data-slot="composer-input"], textarea')).toBeNull();
    expect(view.container.querySelector('[data-slot="chat-header"]')).toBeNull();
  });
});
