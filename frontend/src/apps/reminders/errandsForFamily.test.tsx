// HOME-02: the Tasks form lets an adult start a task for the family. Off by default; hidden for anyone who is not an adult.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ErrandsView } from "@/apps/reminders/ErrandsView";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const made = { id: "errand-one", goal: "Plan the weekend", status: "working", step: "task_step", plan: null, plan_progress: null, result: null, question: null, choices: [], sources: [], link: null, error: null, call_sheet: null, created_at: "2026-12-21T10:00:00Z", mine: true, can_control: true, household: "adults" };
function serve() {
  const posts: unknown[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/errands" && init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return Promise.resolve(Response.json(made, { status: 201 })); }
    return Promise.resolve(Response.json(String(input).endsWith("/api/house/rooms") ? {} : []));
  }) as unknown as typeof fetch;
  return posts;
}
const form = (role: string | null) => renderWithQueryClient(<MemoryRouter><WakeWordPersonContext.Provider value={role ? ({ id: "p1", role } as never) : null}><ErrandsView /></WakeWordPersonContext.Provider></MemoryRouter>);
const start = (view: ReturnType<typeof form>) => { fireEvent.change(view.getByLabelText("What should Home find out?"), { target: { value: "Plan the weekend" } }); fireEvent.click(view.getByRole("button", { name: "Start errand" })); };

test("an adult ticks For the family and the task is sent with household adults", async () => {
  const posts = serve();
  const view = form("adult");
  fireEvent.click(await view.findByRole("checkbox", { name: /For the family/ }));
  start(view);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ goal: "Plan the weekend", household: "adults" });
});

test("left unticked the task stays private: no household is sent", async () => {
  const posts = serve();
  const view = form("owner");
  await view.findByRole("checkbox", { name: /For the family/ });
  start(view);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ goal: "Plan the weekend" });
});

test("a child, a teen and a signed-out view are not offered the choice", async () => {
  for (const role of ["child", "teen", null]) {
    serve();
    const view = form(role);
    await view.findByText("Errands");
    expect(view.queryByRole("checkbox", { name: /For the family/ })).toBeNull();
    cleanup();
  }
});
