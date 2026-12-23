import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ScheduledPage } from "@/apps/scheduled/ScheduledPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import type { Roster } from "@/lib/api";

afterEach(cleanup);

const row = { id: "pw-1", source: "mail", about: "Friday", from: "the school", status: "active", title: "School mail", what_to_check: "Tell me if the school emails about Friday.", every_hours: 4, daily_cap: 1, last_checked_at: "2026-12-22T15:00:00Z", last_notice_at: null };
type Stub = { watches?: unknown; draft?: unknown; calls: string[]; bodies: Record<string, unknown> };

function stub(state: Stub) {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    if (url.endsWith("/api/turn-schedules")) return Promise.resolve(Response.json({ can_run: true, tasks: [] }));
    if (url.endsWith("/api/house/schedules")) return Promise.resolve(Response.json({ schedules: [], others: 0 }));
    if (url.endsWith("/api/price-watches")) return Promise.resolve(Response.json([]));
    if (url.endsWith("/api/coming-up")) return Promise.resolve(Response.json([]));
    if (url.endsWith("/api/scheduled-jobs")) return Promise.resolve(Response.json({ jobs: [], others: null }));
    if (url.endsWith("/api/personal-watches") && method === "GET") return Promise.resolve(Response.json(state.watches ?? []));
    state.calls.push(`${method} ${url.replace(/^.*\/api/, "/api")}`);
    if (init?.body) state.bodies[`${method} ${url.replace(/^.*\/api/, "/api")}`] = JSON.parse(String(init.body));
    if (url.endsWith("/api/watches/draft")) return Promise.resolve(Response.json(state.draft ?? {}));
    return Promise.resolve(Response.json({ ok: true, id: "pw-2" }));
  }) as unknown as typeof fetch;
  return () => { globalThis.fetch = original; };
}
const page = (role = "adult") => renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a", role } as Roster}><ScheduledPage /></WakeWordPersonContext.Provider>);

describe("watches said in words", () => {
  test("a sentence becomes an editable draft, and Accept creates the edited watch", async () => {
    const state: Stub = { calls: [], bodies: {}, draft: { title: "School mail", what_to_check: "Tell me if the school emails about Friday.", source: "mail", about: "Friday", from: "the school", every_hours: 4, daily_cap: 1, unsupported_reason: null } };
    const restore = stub(state);
    try {
      const view = page();
      fireEvent.change(await view.findByLabelText("Add a watch in words"), { target: { value: "tell me if the school emails about Friday" } });
      fireEvent.click(view.getByRole("button", { name: "Draft it" }));
      const hours = await view.findByLabelText("Check every (hours)");
      expect((view.getByLabelText("What to check") as HTMLInputElement).value).toBe("Tell me if the school emails about Friday.");
      expect(state.calls).not.toContain("POST /api/personal-watches");
      fireEvent.change(hours, { target: { value: "6" } });
      fireEvent.click(view.getByRole("button", { name: "Accept" }));
      await waitFor(() => expect(state.calls).toContain("POST /api/personal-watches"));
      expect(state.bodies["POST /api/personal-watches"]).toEqual({ title: "School mail", what_to_check: "Tell me if the school emails about Friday.", source: "mail", about: "Friday", from: "the school", every_hours: 6, daily_cap: 1 });
    } finally { restore(); }
  });
  test("an out-of-range field is named and nothing is sent", async () => {
    const state: Stub = { calls: [], bodies: {}, draft: { title: "t", what_to_check: "Tell me.", source: "calendar", about: "dentist", from: null, every_hours: 4, daily_cap: 1, unsupported_reason: null } };
    const restore = stub(state);
    try {
      const view = page();
      fireEvent.change(await view.findByLabelText("Add a watch in words"), { target: { value: "tell me about the dentist" } });
      fireEvent.click(view.getByRole("button", { name: "Draft it" }));
      fireEvent.change(await view.findByLabelText("Check every (hours)"), { target: { value: "99" } });
      fireEvent.click(view.getByRole("button", { name: "Accept" }));
      expect(await view.findByText(/whole number of hours from 1 to 24/)).toBeInTheDocument();
      expect(state.calls).not.toContain("POST /api/personal-watches");
      expect(view.queryByLabelText("From (optional)")).toBeNull();
    } finally { restore(); }
  });
  test("an unsupported sentence shows the reason and offers no Accept", async () => {
    const state: Stub = { calls: [], bodies: {}, draft: { title: "", what_to_check: "Tell me if my bank texts.", source: null, about: "", from: null, every_hours: 4, daily_cap: 1, unsupported_reason: "Home cannot read your text messages yet. It can watch your mail or your calendar." } };
    const restore = stub(state);
    try {
      const view = page();
      fireEvent.change(await view.findByLabelText("Add a watch in words"), { target: { value: "tell me if my bank texts" } });
      fireEvent.click(view.getByRole("button", { name: "Draft it" }));
      expect(await view.findByText(/cannot read your text messages/)).toBeInTheDocument();
      expect(view.queryByRole("button", { name: "Accept" })).toBeNull();
    } finally { restore(); }
  });
  test("an empty {} draft reply says so in words and shows no fields", async () => {
    const state: Stub = { calls: [], bodies: {}, draft: {} };
    const restore = stub(state);
    try {
      const view = page();
      fireEvent.change(await view.findByLabelText("Add a watch in words"), { target: { value: "tell me something" } });
      fireEvent.click(view.getByRole("button", { name: "Draft it" }));
      expect(await view.findByText(/could not turn that into a watch/)).toBeInTheDocument();
      expect(view.queryByRole("button", { name: "Accept" })).toBeNull();
    } finally { restore(); }
  });
  test("an empty {} watch list renders without a crash and the add box still works", async () => {
    const restore = stub({ calls: [], bodies: {}, watches: {} });
    try {
      const view = page();
      expect(await view.findByLabelText("Add a watch in words")).toBeInTheDocument();
      expect(view.getByText("Nothing scheduled yet.")).toBeInTheDocument();
    } finally { restore(); }
  });
  test("the list shows each sentence, last checked and last notice, and Edit, Pause and Delete call the routes", async () => {
    const state: Stub = { calls: [], bodies: {}, watches: [row, { ...row, id: "pw-9", title: "Old", status: "stopped" }] };
    const restore = stub(state);
    try {
      const view = page();
      expect(await view.findByText("Tell me if the school emails about Friday.")).toBeInTheDocument();
      expect(view.queryByText("Old")).toBeNull();
      expect(view.getByText(/Last notice: never/)).toBeInTheDocument();
      fireEvent.click(view.getByRole("button", { name: "Edit School mail" }));
      fireEvent.change(view.getByLabelText("Title"), { target: { value: "School" } });
      fireEvent.click(view.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(state.calls).toContain("PATCH /api/personal-watches/pw-1"));
      expect((state.bodies["PATCH /api/personal-watches/pw-1"] as { title: string }).title).toBe("School");
      fireEvent.click(view.getByRole("button", { name: "Pause School mail" }));
      await waitFor(() => expect(state.calls).toContain("POST /api/personal-watches/pw-1/pause"));
      expect(state.bodies["POST /api/personal-watches/pw-1/pause"]).toEqual({ paused: true });
      fireEvent.click(view.getByRole("button", { name: "Delete School mail" }));
      await waitFor(() => expect(state.calls).toContain("POST /api/personal-watches/pw-1/stop"));
    } finally { restore(); }
  });
  test("a paused watch is marked and offers Resume; a child sees no watches at all", async () => {
    const restore = stub({ calls: [], bodies: {}, watches: [{ ...row, status: "paused" }] });
    try {
      const view = page();
      expect(await view.findByText("Paused")).toBeInTheDocument();
      expect(view.getByRole("button", { name: "Resume School mail" })).toBeInTheDocument();
      cleanup();
      const kid = page("child");
      expect(kid.queryByLabelText("Add a watch in words")).toBeNull();
      expect(kid.queryByText("School mail")).toBeNull();
    } finally { restore(); }
  });
});
