// A running background job can be stopped from the Activity page, after a confirm; other rows offer no Stop.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ActivityPage } from "@/shell/pages/ActivityPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { ActivityItemView } from "@/lib/api";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const item = (over: Partial<ActivityItemView>): ActivityItemView => ({ id: "job:abc", source: "job", state: "making", title: "Indexing the library", line: null, percent: null, typicalMinutes: null, href: null, at: new Date().toISOString(), ...over });

test("a running job stops after a confirm; a finished row has no Stop", async () => {
  const calls: string[] = [];
  const list = { items: [item({}), item({ id: "picture:1", source: "picture", state: "done", title: "A red fox", href: "/files" })], seenAt: null, dot: "none" as const };
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("/api/activity")) return Promise.resolve(Response.json(list));
    if (url.includes("/api/notifications")) return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({ ok: true }));
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<MemoryRouter><ActivityPage /></MemoryRouter>);
  await waitFor(() => expect(view.getByText("Indexing the library")).toBeTruthy());
  const stops = view.getAllByRole("button", { name: "Stop" });
  expect(stops).toHaveLength(1);
  fireEvent.click(stops[0]!);
  const dialog = await waitFor(() => view.getByRole("alertdialog"));
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(calls.some((call) => call.startsWith("POST") && call.endsWith("/api/jobs/abc/stop"))).toBe(true));
});
