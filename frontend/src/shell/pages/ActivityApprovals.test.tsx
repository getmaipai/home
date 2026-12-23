import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ActivityPage } from "./ActivityPage";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";

let fetch0: typeof fetch;
const posted: string[] = [];
beforeEach(() => {
  fetch0 = globalThis.fetch;
  posted.length = 0;
  globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (init?.method === "POST") { posted.push(url); return json({ id: "approval-1" }); }
    if (url.startsWith("/api/approvals")) return json([{ id: "approval-1", kind: "install_package", personId: "kid", details: {}, summary: 'install "Chess"', askedBy: "Pippa", waited: "Waiting 2 days", status: "pending", decidedByPersonId: null, decidedAt: null, createdAt: "2026-01-01T00:00:00.000Z" }]);
    if (url.startsWith("/api/activity/household")) return json({ people: [] });
    if (url.startsWith("/api/activity")) return json({ items: [], seenAt: null, dot: "none" });
    return json([]);
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = fetch0; });

const show = (role: "adult" | "child") => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><WakeWordPersonContext.Provider value={{ id: "me", role } as never}><ActivityPage /></WakeWordPersonContext.Provider></MemoryRouter></QueryClientProvider>);

test("an adult sees a household ask on Activity and can approve it", async () => {
  const view = show("adult");
  expect(await view.findByText('Pippa wants to install "Chess"')).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(posted).toContain("/api/approvals/approval-1/approve"));
  expect(view.getByRole("button", { name: "Deny" })).toBeTruthy();
});

test("a household ask shows how long it has waited", async () => {
  const view = show("adult");
  await view.findByText('Pippa wants to install "Chess"');
  expect(await view.findByText("Waiting 2 days")).toBeTruthy();
});

test("a child is shown no household ask", async () => {
  const view = show("child");
  await view.findByText("Nothing needs you right now.");
  expect(view.queryByRole("button", { name: "Approve" })).toBeNull();
});
