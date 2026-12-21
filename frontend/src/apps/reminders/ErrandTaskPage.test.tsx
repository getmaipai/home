import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ErrandTaskPage } from "./ErrandTaskPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(() => cleanup());

const errand = {
  id: "errand-one", goal: "Find a quiet kettle", status: "working" as const, step: "task_step" as never,
  plan: ["Check noise ratings", "Compare prices"], plan_progress: 1, result: null, question: null,
  choices: [{ title: "Kettle review", url: "https://example.com/kettle", detail: "Quiet model" }], link: null, error: null,
  call_sheet: null, created_at: "2026-12-21T10:00:00Z", companion_id: null, sources: [] as { title: string; url: string }[],
};

test("task page shows the current plan step and sources, and can pause the task", async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/api/errands/errand-one") && !init?.method) return Promise.resolve(Response.json(errand));
    if (url.endsWith("/api/errands/errand-one/pause")) return Promise.resolve(Response.json({ ...errand, status: "paused" }));
    return Promise.reject(new Error(`Unexpected request ${url}`));
  }) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/reminders/tasks/errand-one"]}><Routes><Route path="/reminders/tasks/:id" element={<ErrandTaskPage />} /></Routes></MemoryRouter>);
    expect(await view.findByText("Find a quiet kettle")).toBeTruthy();
    expect(view.getByText(/Current step: Compare prices/)).toBeTruthy();
    expect(view.getByRole("link", { name: "Kettle review" }).getAttribute("href")).toBe("https://example.com/kettle");
    fireEvent.click(view.getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(calls.some((url) => url.endsWith("/pause"))).toBe(true));
  } finally { globalThis.fetch = originalFetch; }
});

test("a report that lists its own sources does not repeat them in a second list", async () => {
  const originalFetch = globalThis.fetch;
  const report = "# Kettles\n\nQuiet ones exist.\n\n## Sources\n\n- [Guide](https://example.com/guide)";
  globalThis.fetch = mock(() => Promise.resolve(Response.json({ ...errand, status: "done", result: report, choices: [], sources: [{ title: "Guide", url: "https://example.com/guide" }] }))) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/reminders/tasks/errand-one"]}><Routes><Route path="/reminders/tasks/:id" element={<ErrandTaskPage />} /></Routes></MemoryRouter>);
    expect(await view.findByText("Find a quiet kettle")).toBeTruthy();
    expect(await view.findByText("Quiet ones exist.")).toBeTruthy();
    expect(view.queryAllByRole("heading", { name: "Sources" })).toHaveLength(1);
  } finally { globalThis.fetch = originalFetch; }
});
