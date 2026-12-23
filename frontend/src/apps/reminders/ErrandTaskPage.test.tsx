import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ErrandTaskPage } from "./ErrandTaskPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(() => cleanup());

const errand = {
  id: "errand-one", goal: "Find a quiet kettle", status: "working" as const, step: "task_step" as never,
  plan: ["Check noise ratings", "Compare prices", "Write it up"], plan_progress: 1, result: null, question: null,
  choices: [{ title: "Kettle review", url: "https://example.com/kettle", detail: "Quiet model" }], link: null, error: null,
  call_sheet: null, created_at: "2026-12-21T10:00:00Z", updated_at: "2026-12-21T10:30:00Z", companion_id: null, sources: [] as { title: string; url: string }[],
  step_times: ["2026-12-21T10:05:00Z", null, null] as (string | null)[], questions: [] as { question: string; asked_at: string; answer: string | null; answered_at: string | null }[],
};

type Reply = (url: string, init?: RequestInit) => unknown;
async function open(reply: Reply, path = "/activity/tasks/errand-one") {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const body = reply(url, init);
    return body === "404" ? Promise.resolve(Response.json({ error: "No errand like that." }, { status: 404 })) : Promise.resolve(Response.json(body));
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<MemoryRouter initialEntries={[path]}><Routes><Route path="/activity/tasks/:id" element={<ErrandTaskPage />} /><Route path="/activity" element={<p>Activity list</p>} /></Routes></MemoryRouter>);
  return { view, calls, restore: () => { globalThis.fetch = originalFetch; } };
}
const detail = (extra: object) => (url: string) => url.endsWith("/api/errands/errand-one") ? { ...errand, ...extra } : "404";

test("a running task shows its title, state, age, and each step with its state and time", async () => {
  const { view, restore } = await open(detail({}));
  try {
    expect(await view.findByRole("heading", { name: "Find a quiet kettle" })).toBeTruthy();
    expect(view.getAllByText("Running").length).toBeGreaterThan(0);
    expect(view.getByText(/^Started /)).toBeTruthy();
    const steps = view.getAllByRole("listitem").filter((item) => /Check noise|Compare prices|Write it up/.test(item.textContent ?? ""));
    expect(steps).toHaveLength(3);
    expect(steps[0]!.textContent).toMatch(/Done/);
    expect(steps[1]!.textContent).toMatch(/Running/);
    expect(steps[2]!.textContent).toMatch(/Up next/);
    expect(view.getByRole("link", { name: "Kettle review" }).getAttribute("href")).toBe("https://example.com/kettle");
    expect(view.queryByRole("button", { name: /Steer/i })).toBeNull();
  } finally { restore(); }
});

test("sources show the host name beside the page title", async () => {
  const { view, restore } = await open(detail({ choices: [], sources: [{ title: "Guide", url: "https://www.example.com/guide" }, { title: "Review", url: "https://reviews.example.org/k" }] }));
  try {
    expect((await view.findByRole("link", { name: "Guide" })).getAttribute("href")).toBe("https://www.example.com/guide");
    expect(view.getByText("example.com")).toBeTruthy();
    expect(view.getByText("reviews.example.org")).toBeTruthy();
  } finally { restore(); }
});

test("a waiting task shows the question with an answer box that sends through the existing answer path, and earlier answers", async () => {
  let sent = "";
  const { view, calls, restore } = await open((url, init) => {
    if (url.endsWith("/answer")) { sent = String(init?.body); return { ...errand, status: "working" }; }
    return { ...errand, status: "waiting", choices: [], question: "What is the roof area?", questions: [
      { question: "Which county?", asked_at: "2026-12-21T10:01:00Z", answer: "Marin", answered_at: "2026-12-21T10:02:00Z" },
      { question: "What is the roof area?", asked_at: "2026-12-21T10:06:00Z", answer: null, answered_at: null }] };
  });
  try {
    expect((await view.findAllByText("Waiting for you")).length).toBeGreaterThan(0);
    expect(view.getByText("Which county?")).toBeTruthy();
    expect(view.getByText("Marin")).toBeTruthy();
    fireEvent.change(view.getByLabelText("Your answer"), { target: { value: "120" } });
    fireEvent.click(view.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.some((call) => call.startsWith("POST") && call.endsWith("/api/errands/errand-one/answer"))).toBe(true));
    expect(JSON.parse(sent)).toEqual({ answer: "120" });
  } finally { restore(); }
});

test("Stop asks first and only stops after the person confirms", async () => {
  const { view, calls, restore } = await open((_url, init) => init?.method === "POST" ? { ...errand, status: "stopped" } : errand);
  try {
    fireEvent.click(await view.findByRole("button", { name: "Stop" }));
    expect(calls.some((call) => call.endsWith("/cancel"))).toBe(false);
    fireEvent.click(await view.findByRole("button", { name: "Stop task" }));
    await waitFor(() => expect(calls.some((call) => call.startsWith("POST") && call.endsWith("/api/errands/errand-one/cancel"))).toBe(true));
  } finally { restore(); }
});

test("notes a running task keeps while it works are not shown as its result", async () => {
  const { view, restore } = await open(detail({ result: "step notes in progress" }));
  try {
    expect(await view.findByRole("heading", { name: "Find a quiet kettle" })).toBeTruthy();
    expect(view.queryByText("step notes in progress")).toBeNull();
    expect(view.queryByRole("heading", { name: "Result" })).toBeNull();
  } finally { restore(); }
});

test("a finished task renders its result and offers no Stop or answer box", async () => {
  const { view, restore } = await open(detail({ status: "done", plan_progress: 3, result: "# Kettles\n\nQuiet ones exist.", step_times: ["2026-12-21T10:05:00Z", "2026-12-21T10:10:00Z", "2026-12-21T10:15:00Z"] }));
  try {
    expect(await view.findByText("Quiet ones exist.")).toBeTruthy();
    expect(view.getAllByText("Done").length).toBeGreaterThan(0);
    expect(view.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(view.queryByLabelText("Your answer")).toBeNull();
  } finally { restore(); }
});

test("stopped and failed tasks say so", async () => {
  for (const [status, word] of [["stopped", "Stopped"], ["failed", "Failed"]] as const) {
    const { view, restore } = await open(detail({ status, error: "It ran past its week." }));
    try {
      expect(await view.findByText("It ran past its week.")).toBeTruthy();
      expect(view.getAllByText(word).length).toBeGreaterThan(0);
    } finally { restore(); cleanup(); }
  }
});

test("a report that lists its own sources does not repeat them in a second list", async () => {
  const report = "# Kettles\n\nQuiet ones exist.\n\n## Sources\n\n- [Guide](https://example.com/guide)";
  const { view, restore } = await open(detail({ status: "done", result: report, choices: [], sources: [{ title: "Guide", url: "https://example.com/guide" }] }));
  try {
    expect(await view.findByText("Quiet ones exist.")).toBeTruthy();
    expect(view.queryAllByRole("heading", { name: "Sources" })).toHaveLength(1);
  } finally { restore(); }
});

test("a task that is not the viewer's shows the not-found page and nothing else", async () => {
  const { view, restore } = await open(() => "404");
  try {
    expect(await view.findByText("Task not found")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Stop" })).toBeNull();
  } finally { restore(); }
});

test("an empty reply shows the not-found page instead of crashing", async () => {
  const { view, restore } = await open(() => ({}));
  try {
    expect(await view.findByText("Task not found")).toBeTruthy();
  } finally { restore(); }
});

test("the page still reads a reply from an older hub that has no step times or questions", async () => {
  const older: Record<string, unknown> = { ...errand };
  for (const key of ["step_times", "questions", "updated_at"]) delete older[key];
  const { view, restore } = await open(() => older);
  try {
    expect(await view.findByRole("heading", { name: "Find a quiet kettle" })).toBeTruthy();
    expect(view.getAllByText(/Check noise ratings/).length).toBeGreaterThan(0);
  } finally { restore(); }
});

test("a step that acted on the house shows what the read-back found, beside that step", async () => {
  const { view, restore } = await open(detail({ step_actions: [{ step: 1, line: "I turned on the porch light but it still shows off.", read_back: "needs_you" }] }));
  try {
    const line = await view.findByText("I turned on the porch light but it still shows off.");
    expect(line.closest("li")?.textContent).toContain("Compare prices");
  } finally { restore(); cleanup(); }
});

test("a page the task read is listed beside its step as Read with host and path only", async () => {
  const { view, restore } = await open(detail({ page_reads: [{ step: 1, at: "2026-12-21T10:10:00Z", where: "example.com/guide", refused: null }, { step: 1, at: "2026-12-21T10:11:00Z", where: "other.example.org", refused: "no" }] }));
  try {
    const line = await view.findByText("Read example.com/guide");
    expect(line.closest("li")?.textContent).toContain("Compare prices");
    expect(view.getByText("Did not read other.example.org")).toBeTruthy();
    expect(view.container.textContent).not.toContain("?");
  } finally { restore(); cleanup(); }
});
