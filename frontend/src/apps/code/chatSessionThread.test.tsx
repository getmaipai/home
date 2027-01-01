// Track F (driver pass 1): the chat view of a conversation tied to a coding session draws the session's parts with the kit Elements, not plain text lines.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { SessionView, leadingMessages } from "./SessionView";

const realFetch = globalThis.fetch;
/** Set to a `cenv-pc` id to stand for a session on a paired computer; unset is a session on the hub. */
let environmentId: string | undefined;
const session = { id: "csess-t1", title: "Fix the footer", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 1, additions: 1, deletions: 1 }, last_activity_at: "2026-12-25T10:00:00.000Z" };
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 25, 10, minutes)).toISOString();
const DIFF = "@@ -1 +1 @@\n-a\n+b";
const messages = [
  { id: "m0", seq: 1, role: "system", created_at: at(10), parts: [{ type: "notice", text: "handed over" }] },
  { id: "m1", seq: 2, role: "user", created_at: at(11), parts: [{ type: "text", text: "Fix the footer links." }] },
  { id: "m2", seq: 3, role: "agent", created_at: at(12), parts: [
    { type: "tool", tool: "read", status: "done", summary: "a.ts" },
    { type: "tool", tool: "command", status: "done", summary: "bun test", exit_code: 0, output: "" },
    { type: "tool", tool: "file_write", status: "done", summary: "src/Footer.tsx", output: DIFF },
    { type: "text", text: "Side note from me.", author: { kind: "companion", id: "clover" } },
    { type: "image", src: "/chat-art/music.webp", alt: "A sketch", author: { kind: "companion", id: "clover" }, action: "add_to_project" },
  ] },
];
beforeEach(() => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages, has_earlier: false }));
    if (path.endsWith("/messages")) return Promise.resolve(Response.json(messages));
    if (path.endsWith("/api/code/sessions/csess-t1")) return Promise.resolve(Response.json({ session: environmentId ? { ...session, environment_id: environmentId } : session, waiting: null, requests: [], queued_messages: [], queued: [], runs_on: { computer: "Studio", branch: "code/x" } }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session]));
    if (path.includes("/environments")) return Promise.resolve(Response.json({ environments: [] }));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); environmentId = undefined; globalThis.fetch = realFetch; });

const lead = leadingMessages([{ id: "t1", userText: "Why do links break?", replyText: "Old page names, usually.", createdAt: at(1) }, { id: "t2", userText: "copy of the work", replyText: "Ran: x", createdAt: at(30) }], "companion");
const open = () => renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a" } as never}><MemoryRouter><SessionView id="csess-t1" embedded lead={lead} /></MemoryRouter></WakeWordPersonContext.Provider>);

describe("the chat view of a coding conversation", () => {
  test("draws a tool burst, an inline diff, the Project attached line and marked companion turns", async () => {
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="tool-group-burst"]')).toBeTruthy());
    expect(document.querySelector('[data-slot="inline-diff"]')).toBeTruthy();
    expect(document.querySelector('[data-slot="code-project-attached"]')).toBeTruthy();
    expect(document.querySelectorAll('[data-slot="code-author"][data-author="companion"]').length).toBeGreaterThan(0);
    expect(document.querySelector('[data-slot="code-companion-picture"]')).toBeTruthy();
  });
  test("the plain turns from before the work come first; a later copy of the work is not repeated", async () => {
    open();
    await waitFor(() => expect(document.body.textContent).toContain("Why do links break?"));
    expect(document.body.textContent).not.toContain("copy of the work");
  });
  test("PREP-61: a finished session shows no facts line and no Ready word in chat", async () => {
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="tool-group-burst"]')).toBeTruthy());
    await waitFor(() => expect(document.querySelector('[data-slot="code-runs-in"]')).toBeTruthy());
    expect(document.querySelector('[data-slot="code-activity"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Active ");
    expect(document.body.textContent).not.toContain("Ready");
  });
  test("the thread has no old workspace cards (needs-you card, Running elsewhere, Stop all)", async () => {
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="tool-group-burst"]')).toBeTruthy());
    for (const word of ["Running elsewhere", "Stop all", "session running"]) expect(document.body.textContent).not.toContain(word);
  });
  test("a session on the hub says nothing about admins: only a paired computer writes the command audit", async () => {
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="tool-group-burst"]')).toBeTruthy());
    expect(document.querySelector('[data-slot="code-computer-notice"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Admins can see");
  });
  test("the admin-visibility notice shows once, as one quiet line, never a centered paragraph", async () => {
    environmentId = "cenv-pcdemo01";
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="tool-group-burst"]')).toBeTruthy());
    const notice = document.querySelectorAll('[data-slot="code-computer-notice"]');
    expect(notice.length).toBe(1);
    expect(notice[0]!.textContent).toContain("Admins can see who ran which commands on this computer");
    expect(notice[0]!.className).not.toContain("text-center");
  });
  test("R3 (inline note): the admin note lives inside the scrolling thread content, never pinned, so it scrolls away and never clips a message", async () => {
    environmentId = "cenv-pcdemo01";
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="code-computer-notice"]')).toBeTruthy());
    const note = document.querySelector('[data-slot="code-computer-notice"]')!;
    expect(note.closest('[data-slot="aui_thread-viewport"]')).not.toBeNull();
    expect(note.closest('.sticky')).toBeNull();
    expect(note.textContent).toContain("Admins can see who ran which commands on this computer, command text included.");
    expect(note.querySelector("button")?.textContent).toBe("Got it");
    expect(note.className).not.toMatch(/sticky|z-10|bg-background|\bh-\d/);
  });
  test("dismissing the admin note is remembered", async () => {
    environmentId = "cenv-pcdemo01";
    window.localStorage.removeItem("maipai.code.admin-note-dismissed");
    const first = open();
    await waitFor(() => expect(document.querySelector('[data-slot="code-computer-notice"]')).toBeTruthy());
    fireEvent.click(first.getByRole("button", { name: "Got it" }));
    expect(document.querySelector('[data-slot="code-computer-notice"]')).toBeNull();
    cleanup();
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="tool-group-burst"]')).toBeTruthy());
    expect(document.querySelector('[data-slot="code-computer-notice"]')).toBeNull();
    window.localStorage.removeItem("maipai.code.admin-note-dismissed");
  });
  test("a command step is one disclosure row, not two; its output follows the same row", async () => {
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="tool-group-burst"]')).toBeTruthy());
    expect(document.body.textContent).not.toContain("Show output");
    const group = document.querySelector('[data-slot="code-tool-group"]');
    if (group?.querySelector('[data-slot="code-tool-output"]')) expect(group.querySelector('[data-slot="code-tool-output"]')!.className).toContain("group-has-[[aria-expanded=true]]/tools:block");
    expect(document.querySelector('[data-slot="code-thread-body"]')!.className).toContain("scroll-pt-16");
  });
});

describe("the chat turns that lead a coding thread", () => {
  test("a turn the hub mirrored from the session's own transcript is not drawn twice", () => {
    const turns = [
      { id: "t1", userText: "Why do links break?", replyText: "Old page names.", createdAt: at(1) },
      { id: "coding:csess-t1:2", userText: "Fix the footer links.", replyText: "Fixed.", createdAt: at(11) },
    ];
    expect(leadingMessages(turns, "companion").map((m) => m.id)).toEqual(["lead-t1-u", "lead-t1-a"]);
  });
});
