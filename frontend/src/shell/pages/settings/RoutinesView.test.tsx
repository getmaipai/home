// SCHEDULED-JOBS-01 part C: Settings > Routines, the one list of scheduled and standing jobs (read-only briefs, mail
// filters, approved local rules): next run, last result, a pause switch and Delete. Own rows; an owner or admin also
// sees a count of other people's jobs, never their names. Teens and children never see the area.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { RoutinesView } from "@/shell/pages/settings/RoutinesView";
import { settingsArea } from "@/shell/pages/settings/settingsAreas";
import { areaAllows } from "@maipai/ui/src/settings/settingsAudience";
import { makePerson, mockHome } from "@/shell/pages/settings/settingsTestKit";

afterEach(cleanup);

type Job = { id: string; kind: string; title: string; nextRun: string | null; lastResult: string; paused: boolean };
function setup(role: "owner" | "adult", jobs: Job[], others: number | null) {
  const fixture = mockHome();
  const base = globalThis.fetch;
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  let current = jobs;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = (typeof input === "string" ? input : input.toString()).split("?")[0]!;
    const method = init?.method ?? "GET";
    if (url === "/api/scheduled-jobs" && method === "GET") return Promise.resolve(Response.json({ jobs: current, others }));
    if (url.startsWith("/api/scheduled-jobs/") && url.endsWith("/pause")) { calls.push({ method, url, body: JSON.parse(String(init?.body)) }); return Promise.resolve(Response.json({ ok: true })); }
    if (url.startsWith("/api/scheduled-jobs/") && method === "DELETE") { calls.push({ method, url }); current = current.filter((j) => !url.endsWith(`/${j.id}`)); return Promise.resolve(Response.json({ ok: true })); }
    return base(input, init);
  }) as typeof fetch;
  const view = renderWithQueryClient(<MemoryRouter><RoutinesView person={makePerson(role)} onPersonChange={() => {}} /></MemoryRouter>);
  return { view, calls, restore: () => { globalThis.fetch = base; fixture.restore(); } };
}

const BRIEF: Job = { id: "job-1", kind: "brief", title: "Morning mail and calendar note", nextRun: "2026-12-08T12:00:00.000Z", lastResult: "nothing_new", paused: false };

describe("Routines settings", () => {
  test("the area is for adults: a teen and a child never see it", () => {
    const area = settingsArea("routines")!;
    expect(area).toBeTruthy();
    expect(areaAllows(area, { role: "adult", band: "adult" })).toBe(true);
    for (const role of ["teen", "child"] as const) { const person = makePerson(role); expect(areaAllows(area, { role: person.role, band: person.age_band })).toBe(false); }
  });

  test("shows each job with its last result and a next run", async () => {
    const { view, restore } = setup("adult", [BRIEF], null);
    await waitFor(() => expect(view.getByText("Morning mail and calendar note")).toBeTruthy());
    expect(view.getByText(/Nothing new/)).toBeTruthy();
    expect(view.getByText(/Next run/)).toBeTruthy();
    restore();
  });

  test("an empty list says so plainly", async () => {
    const { view, restore } = setup("adult", [], null);
    await waitFor(() => expect(view.getByText("Nothing is scheduled.")).toBeTruthy());
    restore();
  });

  test("the pause switch and Delete call the routes", async () => {
    const { view, calls, restore } = setup("adult", [BRIEF], null);
    await waitFor(() => expect(view.getByText("Morning mail and calendar note")).toBeTruthy());
    await act(async () => fireEvent.click(view.getByRole("switch", { name: "Paused: Morning mail and calendar note" })));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/scheduled-jobs/job-1/pause" && (c.body as { paused: boolean }).paused === true)).toBe(true));
    await act(async () => fireEvent.click(view.getByRole("button", { name: "Delete Morning mail and calendar note" })));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/scheduled-jobs/job-1")).toBe(true));
    await waitFor(() => expect(view.queryByText("Morning mail and calendar note")).toBeNull());
    restore();
  });

  test("an owner sees how many jobs other people have, without names", async () => {
    const { view, restore } = setup("owner", [], 2);
    await waitFor(() => expect(view.getByText("2 scheduled jobs belong to other people in your household.")).toBeTruthy());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(view.getByText("2 scheduled jobs belong to other people in your household.")).toBeTruthy(); // it stays on screen
    restore();
    cleanup();
    const adult = setup("adult", [], null);
    await waitFor(() => expect(adult.view.getByText("Nothing is scheduled.")).toBeTruthy());
    expect(adult.view.queryByText(/belong to other people/)).toBeNull();
    adult.restore();
  });
});
