// PREP-21 composerUnderRow: the box holds only add, the text, mic, voice and Send; folder and machine sit left in a bare row under it; worker, permissions and context sit right.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ChatAgeBandContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { api } from "@/lib/api";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { resetPickStore } from "@/shell/composer/composerPick";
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

describe("composerUnderRow (coding chat, desktop)", () => {
  test("folder and machine are left, then worker, permissions and the context bar on the right; nothing but the box's own buttons in the box", async () => {
    serve({ agent_kind: "local" });
    const base = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith("/context") ? Promise.resolve(Response.json({ used_tokens: 100_500, window_tokens: 400_000 })) : (base as typeof fetch)(input, init)) as unknown as typeof fetch;
    const view = mount();
    await view.findByRole("button", { name: /^Who answers/ });
    await waitFor(() => expect(view.container.querySelector("[data-slot=context-bar]")?.getAttribute("aria-label")).toBe("Context 100.5K / 400K (25%)"));
    const row = view.container.querySelector("[data-slot=aui_composer-footer][data-row=under]")!;
    const order = Array.from(row.querySelectorAll("[data-slot=code-runs-in], [data-slot=code-computer], [data-slot=model-selector-trigger], [data-slot=composer-mode-pill], [data-slot=context-bar]")).map((el) => el.getAttribute("data-slot"));
    expect(row.textContent).toContain("Local coder");
    expect(order).toEqual(["code-runs-in", "code-computer", "model-selector-trigger", "composer-mode-pill", "context-bar"]);
    const box = view.container.querySelector("[data-slot=aui_composer-shell]")!;
    expect(box.querySelector("[data-slot=model-selector-trigger], [data-slot=composer-mode-pill], [data-slot=context-bar]")).toBeNull();
    // One composer row only: no second status strip under the composer.
    expect(view.container.querySelector("[data-slot=status-footer]")).toBeNull();
  });
});
