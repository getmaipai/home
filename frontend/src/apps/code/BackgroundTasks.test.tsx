// Background commands of a running session: listed, each with a Stop that asks first and stops only that one.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { BackgroundTasks } from "./BackgroundTasks";
import { codeApi, type CodeBackgroundTask } from "./codeApi";

const tasks: CodeBackgroundTask[] = [
  { id: "bg-1", name: "bun run dev", description: "Dev server", monitor: false, can_stop: true },
  { id: "bg-2", name: "watch log", description: null, monitor: true, can_stop: false },
];
const stopped: string[] = [];
let list = tasks;
const real = { background: codeApi.background, stopBackground: codeApi.stopBackground };
beforeEach(() => {
  stopped.length = 0; list = tasks;
  codeApi.background = mock(async () => list);
  codeApi.stopBackground = mock(async (_s: string, task: string) => { stopped.push(task); list = list.filter((t) => t.id !== task); return { ok: true as const }; });
});
afterEach(() => { cleanup(); Object.assign(codeApi, real); });

describe("background commands", () => {
  test("Stop asks first, then stops exactly that one", async () => {
    const view = renderWithQueryClient(<BackgroundTasks sessionId="s1" working />);
    await waitFor(() => view.getByText("bun run dev"));
    expect(view.getByText("watch log")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Stop watch log" })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Stop bun run dev" }));
    expect(stopped).toEqual([]);
    fireEvent.click(within(document.body).getByRole("button", { name: "Stop command" }));
    await waitFor(() => expect(view.queryByText("bun run dev")).toBeNull());
    expect(stopped).toEqual(["bg-1"]);
    expect(view.getByText("watch log")).toBeTruthy();
  });
  test("draws nothing when the session is not working", () => {
    const view = renderWithQueryClient(<BackgroundTasks sessionId="s1" working={false} />);
    expect(view.container.textContent).toBe("");
  });
});
