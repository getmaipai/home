// HOME-03 screen: an adult picks the lights and switches a task may turn on or off, sees one grant line per device with a remove control,
// and reads the server's plain refusal for anything else. The list comes from the server (/api/house/task-devices); nothing is listed here.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ErrandsView } from "@/apps/reminders/ErrandsView";
import { ErrandTaskPage } from "@/apps/reminders/ErrandTaskPage";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const REFUSAL = "A task can only turn a light or a switch on or off. Locks, doors, alarms, cameras and everything else stay with you.";
const list = { devices: [{ name: "Porch light", room: "Porch" }, { name: "Fan plug", room: "Other" }], refusal: REFUSAL };
const errand = { id: "errand-one", goal: "Porch at dusk", status: "working", step: "task_step", plan: ["Turn on the porch light"], plan_progress: 0, result: null, question: null, choices: [], sources: [], link: null, error: null, call_sheet: null, created_at: "2026-12-21T10:00:00Z", mine: true, can_control: true, step_times: [null], questions: [], step_actions: [] };
const grantOf = (id: string, scope: string[]) => ({ id, kind: "house_actions", label: "Run these home scenes", scope, uses_left: 5, uses_max: 5, expires_at: "2026-12-30T00:00:00Z", state: "live" });

function serve(extra: (url: string, init?: RequestInit) => unknown | undefined = () => undefined) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const custom = extra(url, init);
    if (custom === "400") return Promise.resolve(Response.json({ error: `Front door: ${REFUSAL}` }, { status: 400 }));
    if (custom === "500") return Promise.resolve(Response.json({ error: "x" }, { status: 500 }));
    if (custom !== undefined) return Promise.resolve(Response.json(custom));
    if (url.endsWith("/api/house/task-devices")) return Promise.resolve(Response.json(list));
    if (url.endsWith("/api/house/rooms")) return Promise.resolve(Response.json({ rooms: [] }));
    if (url === "/api/errands" && init?.method === "POST") return Promise.resolve(Response.json(errand, { status: 201 }));
    if (url.endsWith("/house-grants") && init?.method === "POST") return Promise.resolve(Response.json(grantOf("egrant-new", (JSON.parse(String(init.body)) as { scenes: string[] }).scenes), { status: 201 }));
    return Promise.resolve(Response.json([]));
  }) as unknown as typeof fetch;
  return calls;
}
const person = (role: string) => ({ id: "p1", role }) as never;
const handOff = (role: string | null) => renderWithQueryClient(<MemoryRouter><WakeWordPersonContext.Provider value={role ? person(role) : null}><ErrandsView /></WakeWordPersonContext.Provider></MemoryRouter>);
const page = (role = "owner") => renderWithQueryClient(<MemoryRouter initialEntries={["/activity/tasks/errand-one"]}><WakeWordPersonContext.Provider value={person(role)}><Routes><Route path="/activity/tasks/:id" element={<ErrandTaskPage />} /></Routes></WakeWordPersonContext.Provider></MemoryRouter>);

test("hand-off: an adult sees the server's devices with rooms, none ticked, and the refusal sentence; a child sees nothing and nothing is fetched", async () => {
  const calls = serve();
  const view = handOff("owner");
  expect(await view.findByRole("checkbox", { name: /Porch light/ })).toBeTruthy();
  expect(view.getByRole("checkbox", { name: /Fan plug/ })).toBeTruthy();
  expect(view.getByText(REFUSAL)).toBeTruthy();
  expect(view.getAllByRole("checkbox").every((box) => box.getAttribute("aria-checked") !== "true")).toBe(true);
  cleanup();
  const kidCalls = serve();
  const kid = handOff("child");
  await kid.findByText("Errands");
  expect(kid.queryByText(REFUSAL)).toBeNull();
  expect(kidCalls.some((call) => call.url.includes("task-devices"))).toBe(false);
  expect(calls.length).toBeGreaterThan(0);
});

test("hand-off: each ticked device becomes its own 'device: Name' grant after the task starts", async () => {
  const calls = serve();
  const view = handOff("adult");
  fireEvent.click(await view.findByRole("checkbox", { name: /Porch light/ }));
  fireEvent.click(view.getByRole("checkbox", { name: /Fan plug/ }));
  fireEvent.change(view.getByLabelText("What should Home find out?"), { target: { value: "Porch light at dusk" } });
  fireEvent.click(view.getByRole("button", { name: "Start errand" }));
  await waitFor(() => expect(calls.filter((call) => call.url.endsWith("/house-grants")).length).toBe(2));
  expect(calls.filter((call) => call.url.endsWith("/house-grants")).map((call) => call.body)).toEqual([{ scenes: ["device: Porch light"] }, { scenes: ["device: Fan plug"] }]);
});

test("hand-off: a plain start with no ticks sends no grant", async () => {
  const calls = serve();
  const view = handOff("owner");
  await view.findByRole("checkbox", { name: /Porch light/ });
  fireEvent.change(view.getByLabelText("What should Home find out?"), { target: { value: "Porch light at dusk" } });
  fireEvent.click(view.getByRole("button", { name: "Start errand" }));
  await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/errands")).toBe(true));
  expect(calls.some((call) => call.url.includes("house-grants"))).toBe(false);
});

test("hand-off: a refused grant shows the server's plain sentence and the task still started", async () => {
  serve((url, init) => url.endsWith("/house-grants") && init?.method === "POST" ? "400" : undefined);
  const view = handOff("owner");
  fireEvent.click(await view.findByRole("checkbox", { name: /Porch light/ }));
  fireEvent.change(view.getByLabelText("What should Home find out?"), { target: { value: "Porch light at dusk" } });
  fireEvent.click(view.getByRole("button", { name: "Start errand" }));
  expect(await view.findByText(/stay with you/)).toBeTruthy();
});

test("hand-off: empty and {} replies show no device picker; an unreachable house says so in plain words", async () => {
  serve((url) => url.endsWith("/task-devices") ? { devices: [], refusal: REFUSAL, status: "not_configured" } : undefined);
  const none = handOff("owner");
  expect(await none.findByText("Connect your smart home to pick devices.")).toBeTruthy();
  expect(none.queryByText(REFUSAL)).toBeNull();
  expect(none.queryByRole("checkbox", { name: /Porch light/ })).toBeNull();
  cleanup();
  serve((url) => url.endsWith("/task-devices") ? {} : undefined);
  const empty = handOff("owner");
  await empty.findByText("Errands");
  expect(empty.queryByRole("checkbox", { name: /Porch light/ })).toBeNull();
  cleanup();
  serve((url) => url.endsWith("/task-devices") ? { devices: [], refusal: REFUSAL, status: "unreachable" } : undefined);
  const down = handOff("owner");
  expect(await down.findByText(/could not reach your home/i)).toBeTruthy();
});

test("hand-off: a failed device list says what happened and offers Try again", async () => {
  serve((url) => url.endsWith("/task-devices") ? "500" : undefined);
  const view = handOff("owner");
  expect(await view.findByText(/could not load your devices/i)).toBeTruthy();
  expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("task page: each device grant reads 'This can turn on or off: Porch light.' with its own Stop allowing, which revokes just that grant", async () => {
  const calls = serve((url) => {
    if (url.endsWith("/revoke")) return { ok: true };
    if (url.endsWith("/api/errands/errand-one")) return { ...errand, house_grants: [grantOf("egrant-a", ["device: Porch light"]), grantOf("egrant-b", ["device: Fan plug"])] };
    return undefined;
  });
  const view = page();
  expect(await view.findByText("This can turn on or off: Porch light.")).toBeTruthy();
  expect(view.getByText("This can turn on or off: Fan plug.")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Stop allowing Porch light" }));
  await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/errands/house-grants/egrant-a/revoke")).toBe(true));
  expect(calls.some((call) => call.url.includes("egrant-b"))).toBe(false);
});

test("task page: an open task lets the owner add a device not yet granted; already-granted devices are not offered again", async () => {
  const calls = serve((url) => url.endsWith("/api/errands/errand-one") ? { ...errand, house_grants: [grantOf("egrant-a", ["device: Porch light"])] } : undefined);
  const view = page();
  await view.findByText("This can turn on or off: Porch light.");
  const boxes = await view.findAllByRole("checkbox");
  expect(boxes).toHaveLength(1);
  fireEvent.click(view.getByRole("checkbox", { name: /Fan plug/ }));
  fireEvent.click(view.getByRole("button", { name: "Allow these" }));
  await waitFor(() => expect(calls.some((call) => call.url === "/api/errands/errand-one/house-grants")).toBe(true));
  expect(calls.find((call) => call.url.endsWith("/house-grants"))!.body).toEqual({ scenes: ["device: Fan plug"] });
});

test("task page: when one device fails the rest still go through, the failure is named, and a retry sends only the failed one", async () => {
  let failFan = true;
  const calls = serve((url, init) => {
    if (url.endsWith("/api/errands/errand-one")) return { ...errand, house_grants: [] };
    if (url.endsWith("/house-grants") && init?.method === "POST") {
      const scenes = (JSON.parse(String(init.body)) as { scenes: string[] }).scenes;
      if (scenes[0] === "device: Fan plug" && failFan) return "400";
    }
    return undefined;
  });
  const view = page();
  fireEvent.click(await view.findByRole("checkbox", { name: /Fan plug/ }));
  fireEvent.click(view.getByRole("checkbox", { name: /Porch light/ }));
  fireEvent.click(view.getByRole("button", { name: "Allow these" }));
  await waitFor(() => expect(calls.filter((call) => call.url.endsWith("/house-grants")).length).toBe(2));
  expect(await view.findByText(/Fan plug: could not be allowed/)).toBeTruthy();
  expect(view.getByRole("checkbox", { name: /Fan plug/ }).getAttribute("aria-checked")).toBe("true");
  expect(view.getByRole("checkbox", { name: /Porch light/ }).getAttribute("aria-checked")).not.toBe("true");
  failFan = false;
  fireEvent.click(view.getByRole("button", { name: "Allow these" }));
  await waitFor(() => expect(calls.filter((call) => call.url.endsWith("/house-grants")).length).toBe(3));
  expect(calls.filter((call) => call.url.endsWith("/house-grants")).map((call) => (call.body as { scenes: string[] }).scenes[0])).toEqual(["device: Fan plug", "device: Porch light", "device: Fan plug"]);
});

test("task page: a finished task or a non-adult viewer gets no device picker", async () => {
  serve((url) => url.endsWith("/api/errands/errand-one") ? { ...errand, status: "done", house_grants: [] } : undefined);
  const done = page();
  await done.findByRole("heading", { name: "Porch at dusk" });
  expect(done.queryByRole("button", { name: "Allow these" })).toBeNull();
  cleanup();
  serve((url) => url.endsWith("/api/errands/errand-one") ? { ...errand, house_grants: [] } : undefined);
  const teen = page("teen");
  await teen.findByRole("heading", { name: "Porch at dusk" });
  expect(teen.queryByRole("checkbox")).toBeNull();
});
