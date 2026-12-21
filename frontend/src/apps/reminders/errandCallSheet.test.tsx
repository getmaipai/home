import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ErrandsView } from "@/apps/reminders/ErrandsView";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const errand = { id: "errand-1", goal: "Call a plumber", status: "done", step: "finish", question: null, choices: [], link: "https://example.com/r", error: null, created_at: "2026-12-18T00:00:00Z",
  call_sheet: { phone: "5555550142", tel: "tel:5555550142", hours: "Mon to Fri 8 to 5", script: "Hi, my tap drips.", outcome: null } };

test("a finished call errand shows a tap-to-dial link, hours, script and saves the outcome", async () => {
  const sent: unknown[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") { sent.push(String(input), JSON.parse(String(init.body))); return Promise.resolve(Response.json(errand)); }
    return Promise.resolve(Response.json([errand]));
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<MemoryRouter><ErrandsView /></MemoryRouter>);
  const link = await view.findByRole("link", { name: /Call 5555550142/ });
  expect(link.getAttribute("href")).toBe("tel:5555550142");
  expect(view.getByText("Hi, my tap drips.")).toBeTruthy();
  fireEvent.change(view.getByLabelText("How did the call go?"), { target: { value: "Booked Thursday" } });
  fireEvent.click(view.getByRole("button", { name: "Save outcome" }));
  await waitFor(() => expect(sent[1]).toEqual({ outcome: "Booked Thursday" }));
  expect(sent[0]).toBe("/api/errands/errand-1/outcome");
});

test("a waiting errand shows its question and links to the task answer page when there are no choices", async () => {
  const waiting = { ...errand, status: "waiting", question: "What time works for you?", choices: [], call_sheet: null };
  globalThis.fetch = mock(() => Promise.resolve(Response.json([waiting]))) as unknown as typeof fetch;
  const view = renderWithQueryClient(<MemoryRouter><ErrandsView /></MemoryRouter>);
  expect(await view.findByText("What time works for you?")).toBeTruthy();
  expect(view.getByRole("link", { name: "Open task to answer" }).getAttribute("href")).toBe("/reminders/tasks/errand-1");
});
