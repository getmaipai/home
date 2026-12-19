import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { TaskSchedulesView } from "@/apps/reminders/TaskSchedulesView";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

test("saving a task posts the words, time and days, then refreshes", async () => {
  const sent: unknown[] = [];
  globalThis.fetch = mock((_input: RequestInfo | URL, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return Promise.resolve(Response.json({})); }) as unknown as typeof fetch;
  const changed = mock(() => {});
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: false }} onChanged={changed} />);
  expect(view.getByText(/will not run yet/)).toBeTruthy();
  fireEvent.change(view.getByLabelText("What should it do?"), { target: { value: "Summarize my day." } });
  fireEvent.click(view.getByRole("button", { name: "Save task" }));
  await waitFor(() => expect(changed).toHaveBeenCalled());
  expect(sent[0]).toEqual({ text: "Summarize my day.", time: "08:00", days: [] });
});

test("with a project, the picker is offered", async () => {
  const sent: Record<string, unknown>[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/api/chat-folders")) return Promise.resolve(Response.json([{ id: "folder-aaaaaa", name: "Mornings" }]));
    sent.push(JSON.parse(String(init?.body)));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  const changed = mock(() => {});
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={changed} />);
  await waitFor(() => expect(view.getByLabelText("Project for the result")).toBeTruthy());
});
