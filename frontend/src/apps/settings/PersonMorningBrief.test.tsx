// HOME-04: the guardian's row for a teen's read-only morning brief.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { PersonMorningBrief } from "@/apps/settings/PersonMorningBrief";
import type { PersonRosterEntry } from "@/lib/api";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);
const teen = { id: "p-pippa", display_name: "Pippa", role: "teen", age_band: "teen" } as unknown as PersonRosterEntry;
const row = (value: boolean, extra: Record<string, unknown> = {}) => ({ key: "brief.teen.enabled", value, source: "default", label: "Morning brief", level: "basic", secret: false, ...extra });

function stub(rows: unknown[]) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith("/teen-brief")) return Promise.resolve(Response.json(rows));
    if (url.includes("/api/settings")) return Promise.resolve(Response.json({}));
    throw new Error(`unstubbed fetch: ${url}`);
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("a guardian sees the row with an example and turns it on; it saves as the teen's own key", async () => {
  const server = stub([row(false)]);
  try {
    const view = renderWithQueryClient(<PersonMorningBrief target={teen} />);
    const toggle = await view.findByRole("switch", { name: "Morning brief for Pippa" });
    expect(view.getByText(/Math worksheet due Friday/)).toBeTruthy();
    expect(view.getByText(/never shows mail/)).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() => expect(server.calls.some((c) => c.method === "PUT" && JSON.stringify(c.body) === JSON.stringify({ scope: "person:p-pippa", key: "brief.teen.enabled", value: true }))).toBe(true));
  } finally { server.restore(); }
});

test("a stale ON reads off with its reason, and a person with no row (not a teen) draws nothing", async () => {
  const server = stub([row(false, { source: "user", reason: "Off until a guardian turns it on." })]);
  try {
    const view = renderWithQueryClient(<PersonMorningBrief target={teen} />);
    expect(await view.findByText("Off until a guardian turns it on.")).toBeTruthy();
    expect((view.getByRole("switch") as HTMLElement).getAttribute("aria-checked")).toBe("false");
  } finally { server.restore(); }
  cleanup();
  const none = stub([]);
  try {
    const view = renderWithQueryClient(<PersonMorningBrief target={teen} />);
    await waitFor(() => expect(none.calls.length).toBeGreaterThan(0));
    expect(view.queryByRole("switch")).toBeNull();
  } finally { none.restore(); }
});
