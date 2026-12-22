import { afterEach, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ActivityPage } from "@/shell/pages/ActivityPage";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { api, type Roster } from "@/lib/api";

afterEach(cleanup);

const person = (role: Roster["role"]): Roster => ({ id: "viewer", display_name: "Rae", nickname: null, role, avatar_seed: "viewer", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: role === "child" ? "child" : "adult", controls: null });
const errand = (overrides: Record<string, unknown> = {}) => ({ id: "errand-1", goal: "Find a quiet kettle", status: "done", step: "finish", plan: null, plan_progress: null, result: "Found one", question: null, choices: [], sources: [], link: "https://example.test/kettle", error: null, call_sheet: null, created_at: "2026-12-22T12:00:00Z", ...overrides });

async function show(role: Roster["role"], rows = [errand()]) {
  const originals = { pendingApprovals: api.pendingApprovals, errands: api.errands, activity: api.activity, notificationHistory: api.notificationHistory, markActivitySeen: api.markActivitySeen };
  api.pendingApprovals = async () => [{ id: "approval-1", personId: "other", summary: "use the browser", askedBy: "Kai" }];
  api.errands = async () => rows as never;
  api.activity = async () => ({ items: [], dot: "none" }) as never;
  api.notificationHistory = async () => [];
  api.markActivitySeen = async () => ({ ok: true }) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={person(role)}><MemoryRouter initialEntries={["/activity"]}><ActivityPage /></MemoryRouter></WakeWordPersonContext.Provider></QueryClientProvider>);
  return { view, restore: () => { Object.assign(api, originals); client.clear(); } };
}

test("owner sees household approval actions under Needs you", async () => {
  const { restore } = await show("owner", []);
  try {
    await waitFor(() => expect((document.querySelector("[data-testid='activity-page']")?.textContent ?? "").includes("Needs you")).toBe(true));
    expect(document.querySelector("[data-testid='activity-page']")?.textContent).toContain("Approve");
    expect(document.querySelector("[data-testid='activity-page']")?.textContent).toContain("Deny");
  } finally { restore(); }
});

test("child does not see household approval cards", async () => {
  const { restore } = await show("child", []);
  try {
    await waitFor(() => expect((document.querySelector("[data-testid='activity-page']")?.textContent ?? "").includes("Needs you")).toBe(true));
    expect(document.querySelector("[data-testid='activity-page']")?.textContent).not.toContain("Kai wants to use the browser");
    expect(document.querySelector("[data-testid='activity-page']")?.textContent).not.toContain("Approve");
  } finally { restore(); }
});

test("finished errand appears in Finished with Open", async () => {
  const { restore } = await show("owner");
  try {
    await waitFor(() => expect((document.querySelector("[data-testid='activity-page']")?.textContent ?? "").includes("Finished")).toBe(true));
    expect(document.querySelector("[data-testid='activity-page']")?.textContent).toContain("Find a quiet kettle");
    expect(document.querySelector("[data-testid='activity-page']")?.textContent).toContain("Open");
  } finally { restore(); }
});
