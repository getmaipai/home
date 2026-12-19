import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { TaskSchedulesView } from "@/apps/reminders/TaskSchedulesView";
import { TASK_PRESETS } from "@/apps/reminders/taskPresets";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

test("there are five presets and choosing one fills the form without saving", () => {
  const sent: unknown[] = [];
  globalThis.fetch = mock((_i: RequestInfo | URL, init?: RequestInit) => { if (init?.method === "POST") sent.push(init.body); return Promise.resolve(Response.json({})); }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} presets />);
  expect(TASK_PRESETS).toHaveLength(5);
  fireEvent.click(view.getByRole("button", { name: "Weekly meal plan" }));
  expect((view.getByLabelText("What should it do?") as HTMLTextAreaElement).value).toBe(TASK_PRESETS[0]!.text);
  expect((view.getByLabelText("Time") as HTMLInputElement).value).toBe(TASK_PRESETS[0]!.time);
  expect(sent).toHaveLength(0);
});

test("a saved preset posts its words, time and days", async () => {
  const sent: unknown[] = [];
  globalThis.fetch = mock((_i: RequestInfo | URL, init?: RequestInit) => { if (init?.method === "POST") sent.push(JSON.parse(String(init.body))); return Promise.resolve(Response.json({})); }) as unknown as typeof fetch;
  const changed = mock(() => {});
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={changed} presets />);
  fireEvent.click(view.getByRole("button", { name: "Bills due" }));
  fireEvent.click(view.getByRole("button", { name: "Save task" }));
  await waitFor(() => expect(changed).toHaveBeenCalled());
  const bills = TASK_PRESETS.find((p) => p.id === "bills")!;
  expect(sent[0]).toEqual({ text: bills.text, time: bills.time, days: bills.days });
});

test("without the adults flag no presets show", () => {
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  expect(view.queryByRole("button", { name: "Weekly meal plan" })).toBeNull();
});
