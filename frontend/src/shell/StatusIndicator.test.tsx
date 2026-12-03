import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { StatusIndicator } from "@/shell/StatusIndicator";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

afterEach(cleanup);

const appStatus = (state: "operational" | "degraded" | "down" | "waiting_for_internet") => [{
  id: "chat", name: "Chat", state, paused: state === "degraded", reason: state === "operational" ? null : "Chat isn't working right now.",
  needs: [{ kind: "engine", id: "chat", name: "Brain", state: state === "waiting_for_internet" ? "waiting" : state, purpose: "Chat model", required: true }], history: [], uptimePercent: 100,
}];

describe("StatusIndicator", () => {
  test.each([
    ["operational", "online", "All good"],
    // CHAT-CALM-ERRORS-01d: chat alone affected names the part; more than
    // one part keeps "Something is down" (calmStatus.test.tsx).
    ["degraded", "degraded", "Chat paused"],
    ["waiting_for_internet", "degraded", "Degraded"],
    ["down", "offline", "Chat is down"],
  ] as const)("renders the %s app state and label", async (state, status, label) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/status/apps")) return Promise.resolve(Response.json(appStatus(state)));
      return Promise.resolve(Response.json({ note: null, maintenance: [] }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<MemoryRouter><StatusIndicator /></MemoryRouter>);
      const link = await waitFor(() => {
        const found = view.getByRole("link", { name: label });
        expect(found.querySelector(`[data-status="${status}"]`)).toBeTruthy();
        return found;
      });
      expect(link.getAttribute("href")).toBe("/status");
      if (state !== "operational") expect(link.getAttribute("title")).toBe("Chat isn't working right now.");
    } finally { globalThis.fetch = originalFetch; }
  });

  test("uses maintenance when all apps are working and a part is under maintenance", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/status/apps")) return Promise.resolve(Response.json(appStatus("operational")));
      return Promise.resolve(Response.json({ note: null, maintenance: [{ id: "m1", title: "Voice update", description: "", components: ["voice"], starts_at: "2026-09-30T00:00:00Z", ends_at: "2026-10-01T00:00:00Z", status: "in_progress" }] }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<MemoryRouter><StatusIndicator /></MemoryRouter>);
      const link = await view.findByRole("link", { name: "Maintenance" });
      expect(link.querySelector('[data-status="maintenance"]')).toBeTruthy();
    } finally { globalThis.fetch = originalFetch; }
  });
  const checks = (state: "pass" | "fail") => ({ running: false, last_checked_at: new Date().toISOString(), groups: [{ group: "chat", label: "chat", state: "pass" }, { group: "pictures", label: "pictures", state }], checks: [] });

  test("a failed health check turns an otherwise working status amber (UI-U6)", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/status/apps")) return Promise.resolve(Response.json(appStatus("operational")));
      if (url.includes("/api/health-checks")) return Promise.resolve(Response.json(checks("fail")));
      return Promise.resolve(Response.json({ note: null, maintenance: [] }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<MemoryRouter><StatusIndicator /></MemoryRouter>);
      await waitFor(() => expect(view.container.querySelector('[data-status="degraded"]')).toBeTruthy());
      expect(view.container.querySelector('[data-status="online"]')).toBeNull();
    } finally { globalThis.fetch = originalFetch; }
  });

  test("a member whose health-checks read is refused sees the apps level only (UI-U6)", async () => {
    const originalFetch = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/status/apps")) return Promise.resolve(Response.json(appStatus("operational")));
      if (url.includes("/api/health-checks")) { asked += 1; return Promise.resolve(Response.json({ error: "Only an owner or admin can see this." }, { status: 403 })); }
      return Promise.resolve(Response.json({ note: null, maintenance: [] }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<MemoryRouter><StatusIndicator /></MemoryRouter>);
      await waitFor(() => expect(asked).toBe(1));
      await view.findByRole("link", { name: "All good" });
      expect(view.container.querySelector('[data-status="online"]')).toBeTruthy();
    } finally { globalThis.fetch = originalFetch; }
  });
});
