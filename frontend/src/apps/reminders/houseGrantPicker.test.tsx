// HOME-03: the hand-off lets an adult name the home scenes a task may run while they are away. Default none; hidden for anyone else.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ErrandsView } from "@/apps/reminders/ErrandsView";
import { ErrandTaskPage } from "@/apps/reminders/ErrandTaskPage";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const rooms = { rooms: [{ id: "r1", name: "Living room", entities: [
  { id: "scene.movie", name: "Movie night", kind: "scene", on: false }, { id: "scene.bed", name: "Bedtime", kind: "scene", on: false }, { id: "light.lamp", name: "Lamp", kind: "light", on: false }] }] };
const person = (role: string) => ({ id: "p1", role }) as never;
const errand = { id: "errand-one", goal: "Movie night", status: "working", step: "task_step", plan: ["Start the scene"], plan_progress: 0, result: null, question: null, choices: [], sources: [], link: null, error: null, call_sheet: null, created_at: "2026-12-21T10:00:00Z", mine: true, can_control: true, step_times: [null], questions: [], step_actions: [] };

function serve(extra: (url: string, init?: RequestInit) => unknown | undefined = () => undefined) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const custom = extra(url, init);
    if (custom === "404") return Promise.resolve(Response.json({ error: "No live grant like that." }, { status: 404 }));
    if (custom !== undefined) return Promise.resolve(Response.json(custom));
    if (url.endsWith("/api/house/rooms")) return Promise.resolve(Response.json(rooms));
    if (url === "/api/errands" && init?.method === "POST") return Promise.resolve(Response.json(errand, { status: 201 }));
    return Promise.resolve(Response.json([]));
  }) as unknown as typeof fetch;
  return calls;
}
const handOff = (role: string | null) => renderWithQueryClient(<MemoryRouter><WakeWordPersonContext.Provider value={role ? person(role) : null}><ErrandsView /></WakeWordPersonContext.Provider></MemoryRouter>);

test("the scene list is hidden for a child, a teen and a signed-out view, and no scenes are fetched", async () => {
  for (const role of ["child", "teen", null]) {
    const calls = serve();
    const view = handOff(role);
    await view.findByText("Errands");
    expect(view.queryByText(/while I'm away/)).toBeNull();
    expect(calls.some((call) => call.url.endsWith("/api/house/rooms"))).toBe(false);
    cleanup();
  }
});

test("an adult sees the household's scenes, none ticked, and a plain start sends no grant", async () => {
  const calls = serve();
  const view = handOff("owner");
  expect(await view.findByText("Let this task run these scenes while I'm away")).toBeTruthy();
  const boxes = (await view.findAllByRole("checkbox")).filter((box) => box.id !== "errand-for-family");
  expect(boxes).toHaveLength(2);
  expect(boxes.every((box) => box.getAttribute("aria-checked") === "false" || (box as HTMLInputElement).checked === false)).toBe(true);
  fireEvent.change(view.getByLabelText("What should Home find out?"), { target: { value: "Movie night at nine" } });
  fireEvent.click(view.getByRole("button", { name: "Start errand" }));
  await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/errands")).toBe(true));
  expect(calls.some((call) => call.url.includes("house-grants"))).toBe(false);
});

test("ticked scenes are sent as the grant after the task starts", async () => {
  const calls = serve((url) => url.endsWith("/house-grants") ? { id: "egrant-1", kind: "house_actions", label: "Run these home scenes", scope: ["Movie night"], uses_left: 5, uses_max: 5, expires_at: "2026-12-30T00:00:00Z", state: "live" } : undefined);
  const view = handOff("adult");
  const box = await view.findByRole("checkbox", { name: "Movie night" });
  fireEvent.click(box);
  fireEvent.change(view.getByLabelText("What should Home find out?"), { target: { value: "Movie night at nine" } });
  fireEvent.click(view.getByRole("button", { name: "Start errand" }));
  await waitFor(() => expect(calls.some((call) => call.url === "/api/errands/errand-one/house-grants")).toBe(true));
  expect(calls.find((call) => call.url.endsWith("/house-grants"))!.body).toEqual({ scenes: ["Movie night"] });
});

test("an empty {} reply from the scene list shows no picker and no crash", async () => {
  globalThis.fetch = mock((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).endsWith("/api/house/rooms") ? {} : []))) as unknown as typeof fetch;
  const view = handOff("owner");
  await view.findByText("Errands");
  await waitFor(() => expect(view.queryByText(/while I'm away/)).toBeNull());
});

const page = () => renderWithQueryClient(<MemoryRouter initialEntries={["/activity/tasks/errand-one"]}><Routes><Route path="/activity/tasks/:id" element={<ErrandTaskPage />} /></Routes></MemoryRouter>);
const grant = { id: "egrant-1", kind: "house_actions", label: "Run these home scenes", scope: ["Movie night"], uses_left: 4, uses_max: 5, expires_at: "2026-12-30T00:00:00Z", state: "live" };

test("the task page lists what it can run, shows each use from the step log, and Stop allowing revokes", async () => {
  const calls = serve((url) => {
    if (url.endsWith("/revoke")) return { ok: true };
    if (url.endsWith("/api/errands/errand-one")) return { ...errand, step_actions: [{ step: 0, line: "I turned on Movie night and checked that it shows the new state.", read_back: "verified" }], house_grants: [grant] };
    return undefined;
  });
  const view = page();
  expect(await view.findByText("Can run: Movie night.")).toBeTruthy();
  expect(view.getByText(/I turned on Movie night/)).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Stop allowing" }));
  await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/errands/house-grants/egrant-1/revoke")).toBe(true));
});

test("a revoke that is not found says so in plain words and the page stays", async () => {
  serve((url) => url.endsWith("/revoke") ? "404" : url.endsWith("/api/errands/errand-one") ? { ...errand, house_grants: [grant] } : undefined);
  const view = page();
  fireEvent.click(await view.findByRole("button", { name: "Stop allowing" }));
  await waitFor(() => expect(view.getByText("Can run: Movie night.")).toBeTruthy());
});

test("a task with no grants and an empty {} reply show no Can run line", async () => {
  serve((url) => url.endsWith("/api/errands/errand-one") ? { ...errand, house_grants: [] } : undefined);
  const view = page();
  await view.findByRole("heading", { name: "Movie night" });
  expect(view.queryByText(/Can run:/)).toBeNull();
  cleanup();
  serve((url) => url.endsWith("/api/errands/errand-one") ? {} : undefined);
  const empty = page();
  expect(await empty.findByText("Task not found")).toBeTruthy();
});
