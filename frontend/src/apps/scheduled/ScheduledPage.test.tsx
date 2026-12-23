import { afterEach, describe, expect, test, mock } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ScheduledPage } from "@/apps/scheduled/ScheduledPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import type { Roster } from "@/lib/api";

afterEach(cleanup);

describe("ScheduledPage", () => {
  test("lists my schedules, price watches, and reminders together and deletes an owned schedule", async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/turn-schedules")) return Promise.resolve(Response.json({ can_run: true, tasks: [{ id: "task-1", text: "Water plants", once_at: null, time: "08:00", days: [1], zone: null, state: "active", next_run: "2026-12-21T08:00:00Z" }] }));
      if (url.endsWith("/api/house/schedules")) return Promise.resolve(Response.json({ schedules: [], others: 0 }));
      if (url.endsWith("/api/price-watches")) return Promise.resolve(Response.json([{ id: "watch-1", url: "https://example.com/item", label: "Lamp", below: 20, currency: "USD", status: "watching", paused: false, price: 25, checked_at: null, error: null }]));
      if (url.endsWith("/api/coming-up")) return Promise.resolve(Response.json([{ id: "rem-1", kind: "reminder", text: "Take bins out", at: "2026-12-21T19:00:00Z" }]));
      if (url.endsWith("/api/personal-watches")) return Promise.resolve(Response.json([{ id: "pw-1", source: "mail", about: "School", from: "school@example.com", status: "active", title: "School mail", what_to_check: "Tell me if the school emails.", every_hours: 4, daily_cap: 1, last_checked_at: null, last_notice_at: null }]));
      if (url.endsWith("/api/scheduled-jobs")) return Promise.resolve(Response.json({ jobs: [{ id: "job-1", kind: "brief", title: "Morning brief", nextRun: null, lastResult: "never", paused: false }], others: null }));
      if (url.endsWith("/api/personal-watches/pw-1/stop") && init?.method === "POST") { calls.push("stop pw-1"); return Promise.resolve(Response.json({ ok: true })); }
      if (url.endsWith("/api/turn-schedules/task-1") && init?.method === "DELETE") { calls.push("delete task-1"); return Promise.resolve(Response.json({ ok: true })); }
      if (url.endsWith("/api/turn-schedules/task-1/pause") && init?.method === "POST") { calls.push("pause task-1"); return Promise.resolve(Response.json({ ok: true })); }
      throw new Error(`Unstubbed request: ${init?.method ?? "GET"} ${url}`);
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a", role: "adult" } as Roster}><ScheduledPage /></WakeWordPersonContext.Provider>);
      expect(await view.findByText("Water plants")).toBeInTheDocument();
      expect(view.getByText("Lamp")).toBeInTheDocument();
      expect(view.getByText("Take bins out")).toBeInTheDocument();
      expect(view.getByText("Tell me if the school emails.")).toBeInTheDocument();
      expect(view.getByText("Morning brief")).toBeInTheDocument();
      fireEvent.click(view.getByRole("button", { name: "Delete School mail" }));
      await waitFor(() => expect(calls).toContain("stop pw-1"));
      fireEvent.click(view.getByRole("button", { name: /Delete.*Water plants/i }));
      await waitFor(() => expect(calls).toContain("delete task-1"));
    } finally { globalThis.fetch = original; }
  });
});
