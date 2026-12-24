import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { fireEvent } from "@testing-library/react";
import { MadePage } from "@/shell/pages/MadePage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });
const stub = (items: unknown[]) => { globalThis.fetch = mock(() => Promise.resolve(Response.json({ items }))) as unknown as typeof fetch; };
const page = () => renderWithQueryClient(<MemoryRouter><MadePage /></MemoryRouter>);

test("a result shows what made it and offers Open", async () => {
  stub([{ id: "art-aaaaaa", title: "Why drink water in the morning?", origin: "task", created_at: new Date().toISOString(), open: { conversation_id: "conv-aaaaaa", turn_id: "turn-aaaaaa" } }]);
  const view = page();
  await waitFor(() => expect(view.getByText("Why drink water in the morning?")).toBeTruthy());
  expect(view.getByText(/From a scheduled task/)).toBeTruthy();
  expect(view.getByRole("button", { name: "Open" })).toBeTruthy();
});

test("an errand result says so, and an empty list says nothing is made yet", async () => {
  stub([{ id: "errand-aaaaaa", title: "Find a good travel kettle", origin: "errand", created_at: new Date().toISOString(), open: { errand_id: "errand-aaaaaa" } }]);
  const first = page();
  await waitFor(() => expect(first.getByText(/From an errand/)).toBeTruthy());
  cleanup();
  stub([]);
  const second = page();
  await waitFor(() => expect(second.getByText("Nothing made yet")).toBeTruthy());
});

test("Open on a finished errand goes to its task page, not the Reminders list", async () => {
  stub([{ id: "errand-aaaaaa", title: "Find a good travel kettle", origin: "errand", created_at: new Date().toISOString(), open: { errand_id: "errand-aaaaaa" } }]);
  const view = renderWithQueryClient(<MemoryRouter initialEntries={["/made"]}><Routes><Route path="/made" element={<MadePage />} /><Route path="/activity/tasks/:id" element={<p>task page</p>} /><Route path="*" element={<p>elsewhere</p>} /></Routes></MemoryRouter>);
  await waitFor(() => view.getByRole("button", { name: "Open" }));
  fireEvent.click(view.getByRole("button", { name: "Open" }));
  await waitFor(() => expect(view.getByText("task page")).toBeTruthy());
});

test("the empty list says what makes a report", async () => {
  stub([]);
  const view = page();
  await waitFor(() => expect(view.getByText(/Tasks that read pages come back as a report with their sources/)).toBeTruthy());
});
