// S2 + S3 (phone): the worker tap in the meta row opens the picker sheet with Level; "Allowed for this session" opens the allowances sheet.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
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
const row = { id: "csess-p2", title: "Fix the footer", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", agent_kind: "local", changes: { files: 1, additions: 1, deletions: 1 }, last_activity_at: at(20), created_at: at(0) };
const messages = [{ id: "m1", seq: 1, role: "user", created_at: at(11), parts: [{ type: "text", text: "Fix it." }] }, { id: "m2", seq: 2, role: "agent", created_at: at(12), parts: [{ type: "text", text: "Done." }] }];
const allowances = [{ id: "a1", effect: "command", detail: "bun test" }, { id: "a2", effect: "command", detail: "git status" }];

beforeEach(() => {
  resetPickStore(); localStorage.clear(); setChatWorkspace("csess-p2", "conv-p2");
  api.codingAccess = (async () => ({ allowed: true, can_create: true })) as never;
  window.matchMedia = ((query: string) => ({ matches: /max-width/.test(query), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as never;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages, has_earlier: false }));
    if (path.endsWith("/messages")) return Promise.resolve(Response.json(messages));
    if (path.endsWith("/allowances")) return Promise.resolve(Response.json(allowances));
    if (path.endsWith("/context")) return Promise.resolve(Response.json({ used_tokens: 10, window_tokens: 100, source: "engine", model_name: "Qwen" }));
    if (path.endsWith("/api/code/sessions/csess-p2")) return Promise.resolve(Response.json({ session: row, waiting: null, requests: [], queued_messages: [], queued: [], runs_on: { computer: "Studio", branch: "code/x" } }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([row]));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard", "boost"], last: "standard" }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); setChatWorkspace(null); resetPickStore(); api.codingAccess = realAccess; window.matchMedia = realMatch; globalThis.fetch = realFetch; });

const mount = () => renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a" } as never}><ChatAgeBandContext.Provider value="adult"><MemoryRouter><SessionView id="csess-p2" embedded /></MemoryRouter></ChatAgeBandContext.Provider></WakeWordPersonContext.Provider>);

describe("a live coding thread on a phone", () => {
  test("the worker tap opens the picker sheet, and it lists Level with only the levels the hub offers", async () => {
    const view = mount();
    fireEvent.click(await view.findByRole("button", { name: "Who answers" }));
    const local = await view.findByRole("menuitemradio", { name: /Local coder/ });
    fireEvent.click(local);
    await waitFor(() => expect(view.getAllByText("Level").length).toBeGreaterThan(0));
    // Standard shows twice: once as the meta row's own Level control, once in the sheet.
    expect(view.getAllByText("Standard").length).toBeGreaterThan(0);
    expect(view.getByText("Boost")).toBeTruthy();
    expect(view.queryByText("Max")).toBeNull();
  });
  test("the open picker sheet is not clipped by an sr-only wrapper and is not inside the composer's stacking context", async () => {
    const view = mount();
    const trigger = await view.findByRole("button", { name: "Who answers" });
    fireEvent.click(trigger);
    const sheet = await view.findByRole("menu", { name: "Who answers" });
    expect(sheet.closest(".sr-only")).toBeNull();
    // Mounted on the body: the sticky composer footer is a stacking context that sits under the meta row and the thread.
    expect(sheet.closest("form")).toBeNull();
    expect(sheet.closest('[data-slot="composer-agent-picker"]')?.parentElement?.parentElement).toBe(document.body);
  });
  test("the meta row says how many things this session may do without asking, and opens the allowances sheet", async () => {
    const view = mount();
    const entry = await view.findByRole("button", { name: /Allowed for this session/ });
    await waitFor(() => expect(entry.textContent).toContain("2"));
    fireEvent.click(entry);
    await waitFor(() => expect(view.getByText("bun test")).toBeTruthy());
    expect(view.getByText("git status")).toBeTruthy();
  });
});
