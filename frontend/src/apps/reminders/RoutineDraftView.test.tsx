// HOME-06: "Describe a routine" shows a draft as editable rows. Nothing is saved until Accept; accepting posts to the same
// /api/turn-schedules endpoint a hand-made task uses.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { TaskSchedulesView } from "@/apps/reminders/TaskSchedulesView";
import { routineEntryText } from "@/apps/reminders/RoutineDraftView";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const ENTRY = { title: "Pack bag", message: "Pack your bag and check the weather.", days: ["mon", "tue", "wed", "thu", "fri"], time: "07:15", person: "Mia", kind: "reminder" as const };
const LIBRARY = { title: "Library books", message: "Take the library books.", days: ["fri"], time: "07:15", kind: "reminder" };

function fakeHub(draft: unknown, options: { draftStatus?: number } = {}) {
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/chat-folders")) return Promise.resolve(Response.json([]));
    if (init?.method === "POST") posts.push({ url, body: JSON.parse(String(init.body)) });
    if (url.includes("/api/routines/draft")) return Promise.resolve(Response.json(draft, { status: options.draftStatus ?? 200 }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  return posts;
}

async function openAndDraft(view: ReturnType<typeof renderWithQueryClient>) {
  fireEvent.click(view.getByRole("button", { name: "Describe a routine" }));
  fireEvent.change(view.getByLabelText("Describe your routine"), { target: { value: "every school morning at 7:15 remind Mia to pack her bag" } });
  fireEvent.click(view.getByRole("button", { name: "Draft it" }));
}

test("the draft shows editable rows and saves nothing", async () => {
  const posts = fakeHub({ entries: [ENTRY, LIBRARY], warnings: ["One entry was left out."] });
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  await openAndDraft(view);
  await waitFor(() => expect(view.getByDisplayValue("Pack bag")).toBeTruthy());
  expect(view.getByDisplayValue("Library books")).toBeTruthy();
  expect(view.getByText("One entry was left out.")).toBeTruthy();
  expect(posts.map((p) => p.url.replace(/^.*\/api/, "/api"))).toEqual(["/api/routines/draft"]);
});

test("Accept one posts that row, edited, to the existing turn-schedule endpoint and removes it", async () => {
  const posts = fakeHub({ entries: [ENTRY, LIBRARY], warnings: [] });
  const changed = mock(() => {});
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={changed} />);
  await openAndDraft(view);
  await waitFor(() => expect(view.getByDisplayValue("Pack bag")).toBeTruthy());
  fireEvent.change(view.getAllByLabelText("Time of entry")[0]!, { target: { value: "07:30" } });
  fireEvent.click(view.getByRole("button", { name: "Accept: Pack bag" }));
  await waitFor(() => expect(changed).toHaveBeenCalled());
  const saved = posts.filter((p) => p.url.includes("/api/turn-schedules"));
  expect(saved).toHaveLength(1);
  expect(saved[0]!.body).toEqual({ text: "Remind Mia: Pack your bag and check the weather.", time: "07:30", days: [1, 2, 3, 4, 5] });
  expect(view.queryByDisplayValue("Pack bag")).toBeNull();
  expect(view.getByDisplayValue("Library books")).toBeTruthy();
});

test("Accept all posts every row, and Discard drops one without posting", async () => {
  const posts = fakeHub({ entries: [ENTRY, LIBRARY], warnings: [] });
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  await openAndDraft(view);
  await waitFor(() => expect(view.getByDisplayValue("Pack bag")).toBeTruthy());
  fireEvent.click(view.getByRole("button", { name: "Discard: Library books" }));
  expect(view.queryByDisplayValue("Library books")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Accept all" }));
  await waitFor(() => expect(posts.filter((p) => p.url.includes("/api/turn-schedules"))).toHaveLength(1));
  await waitFor(() => expect(view.queryByDisplayValue("Pack bag")).toBeNull());
});

test("an empty {} reply shows plain words and no rows, and never crashes", async () => {
  const posts = fakeHub({});
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  await openAndDraft(view);
  await waitFor(() => expect(view.getByText(/Nothing came back to review/)).toBeTruthy());
  expect(view.queryByRole("button", { name: "Accept all" })).toBeNull();
  expect(posts.filter((p) => p.url.includes("/api/turn-schedules"))).toHaveLength(0);
});

test("a failed draft leaves no rows and creates nothing", async () => {
  const posts = fakeHub({ error: "I could not draft that right now. Nothing was saved." }, { draftStatus: 503 });
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  await openAndDraft(view);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(view.queryByRole("button", { name: "Accept all" })).toBeNull();
});

test("the text a row saves", () => {
  expect(routineEntryText({ ...ENTRY, kind: "reminder" })).toBe("Remind Mia: Pack your bag and check the weather.");
  expect(routineEntryText({ ...LIBRARY, kind: "reminder" })).toBe("Remind me: Take the library books.");
  expect(routineEntryText({ title: "Weather", message: "", days: ["mon"], time: "07:00", kind: "turn" })).toBe("Weather");
  expect(routineEntryText({ ...ENTRY, kind: "turn", message: "Read the weather." })).toBe("Read the weather. (for Mia)");
  expect(routineEntryText({ ...ENTRY, message: "x".repeat(600) }).length).toBe(500);
});
