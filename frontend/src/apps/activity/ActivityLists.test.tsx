import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ActivityPage } from "@/shell/pages/ActivityPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(() => cleanup());

test("shows waiting, working, and finished feed items in the unified inbox", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    if (url.includes("/api/notifications/history")) return Promise.resolve(Response.json([]));
    if (url.includes("/api/activity/seen")) return Promise.resolve(Response.json({ seenAt: new Date().toISOString() }));
    if (url.includes("/api/activity")) return Promise.resolve(Response.json({ seenAt: null, dot: "none", items: [
      { id: "q1", source: "job", state: "waiting", title: "Choose a time", line: "Your answer is needed", href: null, at: new Date().toISOString() },
      { id: "j1", source: "job", state: "making", title: "Find a plumber", line: "Calling the next shop", href: null, at: new Date().toISOString() },
      { id: "d1", source: "job", state: "done", title: "Dishwasher fixed", line: "Finished", href: null, at: new Date().toISOString() },
    ] }));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/activity"]}><Routes><Route path="/activity" element={<ActivityPage />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(view.getByText("Choose a time")).toBeTruthy());
    expect(view.getByRole("region", { name: "Waiting on you" }).textContent).toContain("Choose a time");
    expect(view.getByRole("region", { name: "Working" }).textContent).toContain("Find a plumber");
    expect(view.getByRole("region", { name: "Done" }).textContent).toContain("Dishwasher fixed");
    expect(view.getByText("Find a plumber")).toBeTruthy();
    expect(view.getByText("Dishwasher fixed")).toBeTruthy();
  } finally { globalThis.fetch = original; }
});

test("HOME-02: a task started for the family carries a Family badge in the working list, and an ordinary one does not", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    if (url.includes("/api/notifications/history")) return Promise.resolve(Response.json([]));
    if (url.includes("/api/activity/seen")) return Promise.resolve(Response.json({ seenAt: new Date().toISOString() }));
    if (url.includes("/api/activity")) return Promise.resolve(Response.json({ seenAt: null, dot: "none", items: [
      { id: "errand:a", source: "job", state: "making", title: "Plan the Saturday trip", line: null, href: null, at: new Date().toISOString(), family: true },
      { id: "errand:b", source: "job", state: "making", title: "Find a kettle", line: null, href: null, at: new Date().toISOString() },
    ] }));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/activity"]}><Routes><Route path="/activity" element={<ActivityPage />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(view.getByText("Plan the Saturday trip")).toBeTruthy());
    const working = view.getByRole("region", { name: "Working" });
    expect(working.textContent?.match(/Family/g)?.length).toBe(1);
    expect(view.getAllByText("Family").length).toBe(1);
  } finally { globalThis.fetch = original; }
});

test("HOME-02: a household task another adult started names who started it", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    if (url.includes("/api/notifications/history")) return Promise.resolve(Response.json([]));
    if (url.includes("/api/activity/seen")) return Promise.resolve(Response.json({ seenAt: new Date().toISOString() }));
    if (url.includes("/api/activity")) return Promise.resolve(Response.json({ seenAt: null, dot: "none", items: [
      { id: "errand:a", source: "job", state: "making", title: "Plan the Saturday trip", line: null, href: null, at: new Date().toISOString(), family: true, startedBy: "Riley" },
    ] }));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/activity"]}><Routes><Route path="/activity" element={<ActivityPage />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(view.getByText("Plan the Saturday trip")).toBeTruthy());
    expect(view.getByText("Family task from Riley")).toBeTruthy();
  } finally { globalThis.fetch = original; }
});

test("an errand that is both in the errands list and in the activity feed shows once, with no duplicate-key warning", async () => {
  const original = globalThis.fetch;
  const errorSpy = mock(() => {});
  const originalError = console.error;
  console.error = errorSpy as unknown as typeof console.error;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    if (url.includes("/api/notifications/history")) return Promise.resolve(Response.json([]));
    if (url.includes("/api/activity/seen")) return Promise.resolve(Response.json({ seenAt: new Date().toISOString() }));
    if (url.includes("/api/errands")) return Promise.resolve(Response.json([{ id: "e1", goal: "Find a dishwasher", status: "waiting", step: "ask", question: "Quieter or cheaper?", created_at: new Date().toISOString() }]));
    if (url.includes("/api/activity")) return Promise.resolve(Response.json({ seenAt: null, dot: "none", items: [
      { id: "errand:e1", source: "job", state: "attention", title: "Find a dishwasher", line: "Quieter or cheaper?", href: null, at: new Date().toISOString() },
    ] }));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/activity"]}><Routes><Route path="/activity" element={<ActivityPage />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(view.getAllByText("Find a dishwasher").length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(view.getAllByText("Find a dishwasher").length).toBe(1);
    expect(errorSpy.mock.calls.some((c: unknown[]) => String(c[0]).includes("same key"))).toBe(false);
  } finally { globalThis.fetch = original; console.error = originalError; }
});
