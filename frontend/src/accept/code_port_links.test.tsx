// Phase 3 port P2: every in-app link to a coding session opens its chat address, not the old Code screen. Where only the session id is known the hub's own
// session-to-conversation lookup (the one the /apps/code redirect uses) finds the chat; if it cannot, the old address stays as the safe fallback.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { ComponentType } from "react";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { CodeActionsRender, CodeHelpersRender } from "@/apps/chat/chatCodeCards";
import { ProjectDetailPage } from "@/apps/projects/ProjectDetailPage";
import { fakeHub, person, renderAt, type FakeHub } from "@/apps/projects/projectsTestKit";
import { runningNowView } from "@/shell/runningNow";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname}{l.search}</output>; };
const session = { id: "csess-abc123", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "auto_edit", state: "done", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-16T10:00:00.000Z" };
const helper = { ...session, id: "csess-helper1", title: "Check the wiring", parent_session_id: "csess-abc123", state: "idle", agent_kind: "claude", model: null, effort: null };

function stubHub(lookup: "found" | "missing") {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = String(input);
    if (/\/api\/code\/sessions\/csess-[a-z0-9]+\/conversation$/.test(url)) {
      if (lookup === "missing") return Promise.resolve(Response.json({ error: "No chat holds that session." }, { status: 404 }));
      return Promise.resolve(Response.json({ conversation_id: url.includes("helper1") ? "conv-helper" : "conv-main" }));
    }
    if (url.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([helper]));
    if (url.endsWith("/messages")) return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({ session, requests: [], coding_notice: null, waiting: null, queued: [], queued_messages: [], runs_on: { computer: "Study Mac", branch: null } }));
  }) as unknown as typeof fetch;
}

const draw = (Render: ComponentType<never>) => {
  const Part = Render as unknown as ComponentType<{ data: { session_id: string } }>;
  return renderWithQueryClient(<MemoryRouter initialEntries={["/chat?conversation=conv-main"]}><Part data={{ session_id: "csess-abc123" }} /><Where /></MemoryRouter>);
};

describe("P2: chat cards open the session's chat", () => {
  beforeEach(() => stubHub("found"));

  test("Open in Code goes to the chat that holds the session", async () => {
    const view = draw(CodeActionsRender as never);
    fireEvent.click(await within(view.container).findByRole("button", { name: "Open in Code" }));
    await waitFor(() => expect(view.getByTestId("where").textContent).toBe("/chat?conversation=conv-main"));
  });

  test("a helper card's Open goes to the helper's chat", async () => {
    const view = draw(CodeHelpersRender as never);
    fireEvent.click(await within(view.container).findByRole("button", { name: "Open" }));
    await waitFor(() => expect(view.getByTestId("where").textContent).toBe("/chat?conversation=conv-helper"));
  });

  test("when no chat is found the old address stays, so the redirect still lands somewhere", async () => {
    stubHub("missing");
    const view = draw(CodeActionsRender as never);
    fireEvent.click(await within(view.container).findByRole("button", { name: "Open in Code" }));
    await waitFor(() => expect(view.getByTestId("where").textContent).toBe("/apps/code/csess-abc123"));
  });
});

describe("P2: the project page opens a session's chat", () => {
  let hub: FakeHub;
  beforeEach(() => {
    hub = fakeHub();
    const base = hub.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/api/code/sessions/csess-demodone/conversation")) return Promise.resolve(Response.json({ conversation_id: "conv-done" }));
      return base(input, init);
    }) as unknown as typeof fetch;
  });

  test("clicking a session row lands in its chat", async () => {
    const view = renderAt(<><Routes><Route path="/projects/:id" element={<ProjectDetailPage person={person()} />} /><Route path="*" element={null} /></Routes><Where /></>, "/projects/proj-clover");
    fireEvent.click(await view.findByRole("link", { name: /Add a dark theme/ }));
    await waitFor(() => expect(view.getByTestId("where").textContent).toBe("/chat?conversation=conv-done"));
  });
});

describe("P2: the running-now row", () => {
  const job = (extra: Record<string, unknown>) => ({ id: "code:csess-abc123", kind: "coding_session", state: "waiting_for_you", startedBy: "marlow", forPerson: "marlow", title: "Fix the build", actions: ["stop", "open"], ...extra });
  const href = (extra: Record<string, unknown>) => runningNowView({ jobs: [job(extra)] as never, viewer: { id: "marlow", band: "adult", admin: false }, now: Date.now() }).waiting[0]!.href;

  test("a coding job that names its chat opens that chat", () => {
    expect(href({ conversationId: "conv-main" })).toBe("/chat?conversation=conv-main");
  });

  test("a coding job with no chat named keeps the old address (the redirect finds the chat)", () => {
    expect(href({})).toBe("/apps/code/csess-abc123");
  });
});
