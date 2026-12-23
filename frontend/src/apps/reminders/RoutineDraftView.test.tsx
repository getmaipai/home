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

// HOME-06 photo half: "From a photo" is offered only when the person's photo uploads are on.
function hubWithPhotos(photoDraft: unknown, uploadsOn = true) {
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("/api/chat-folders")) return Promise.resolve(Response.json([]));
    if (url.includes("/api/auth/me")) return Promise.resolve(Response.json({ id: "p1", age_band: "adult" }));
    if (url.includes("/api/settings?")) return Promise.resolve(Response.json([{ key: "chat.photo_uploads", value: uploadsOn, source: "self" }]));
    if (url.includes("/api/routines/draft-photo")) return Promise.resolve(Response.json(photoDraft));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  return calls;
}
const pickPhoto = (view: ReturnType<typeof renderWithQueryClient>) => {
  fireEvent.click(view.getByRole("button", { name: "Describe a routine" }));
  return view.findByLabelText("From a photo").then((input) => fireEvent.change(input, { target: { files: [new File([new Uint8Array([1, 2, 3])], "letter.png", { type: "image/png" })] } }));
};

test("the From a photo button is hidden when photo uploads are off or unknown", async () => {
  hubWithPhotos({}, false);
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  fireEvent.click(view.getByRole("button", { name: "Describe a routine" }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.queryByLabelText("From a photo")).toBeNull();
  cleanup();
  fakeHub({});
  const bare = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  fireEvent.click(bare.getByRole("button", { name: "Describe a routine" }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(bare.queryByLabelText("From a photo")).toBeNull();
});

test("a photo is sent as a form, the draft shows rows, a flagged date says check this date, and nothing is saved", async () => {
  const calls = hubWithPhotos({ entries: [{ ...ENTRY, title: "Trip", date: "2027-04-03", check_date: true, days: ["sat"] }], warnings: ["1 date was in the past, so it was left out."] });
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  await pickPhoto(view);
  await waitFor(() => expect(view.getByDisplayValue("Trip")).toBeTruthy());
  expect(view.getByText("Check this date")).toBeTruthy();
  expect(view.getByText(/in the past/)).toBeTruthy();
  const sent = calls.find((c) => c.url.includes("/api/routines/draft-photo"))!;
  expect(sent.init?.body).toBeInstanceOf(FormData);
  expect(calls.some((c) => c.url.includes("/api/turn-schedules") && c.init?.method === "POST")).toBe(false);
});

test("accepting a dated row saves it for that one date", async () => {
  const calls = hubWithPhotos({ entries: [{ ...ENTRY, title: "Trip", date: "2027-04-03", days: ["sat"] }], warnings: [] });
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  await pickPhoto(view);
  await waitFor(() => expect(view.getByDisplayValue("Trip")).toBeTruthy());
  fireEvent.click(view.getByRole("button", { name: "Accept: Trip" }));
  await waitFor(() => expect(calls.some((c) => c.url.includes("/api/turn-schedules") && c.init?.method === "POST")).toBe(true));
  const body = JSON.parse(String(calls.find((c) => c.url.includes("/api/turn-schedules") && c.init?.method === "POST")!.init!.body)) as Record<string, unknown>;
  expect(body.once_at).toBe(new Date("2027-04-03T07:15").toISOString());
  expect(body.days).toBeUndefined();
});

test("an empty {} photo reply shows plain words and no rows", async () => {
  hubWithPhotos({});
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={() => {}} />);
  await pickPhoto(view);
  await waitFor(() => expect(view.getByText(/Nothing came back to review/)).toBeTruthy());
  expect(view.queryByRole("button", { name: "Accept all" })).toBeNull();
});
