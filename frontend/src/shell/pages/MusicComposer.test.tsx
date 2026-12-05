// MUSIC-CREATE-PREVIEW: Write it for me fills the fields and starts nothing; Undo puts them back; advice never blocks Make.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { MusicComposer } from "./MusicComposer";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

let originalFetch: typeof fetch;
let calls: Array<{ url: string; method: string; body: string }>;
const SHEET = { title: "Paper Boat", caption: "English, folk pop, female lead vocal, acoustic guitar, warm, 90 BPM", lyrics: "[Verse]\nRain on the pane\nA boat on the stream\n[Chorus]\nSail away\nSail away", instrumental: false, language: "en", bpm: 90, key: "G major", seconds: 70, cut: false };
let sheet: typeof SHEET & Record<string, unknown>;
beforeEach(() => {
  calls = []; sheet = { ...SHEET };
  originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, method: init?.method ?? "GET", body: String(init?.body ?? "") });
    if (url === "/api/music/status") return Promise.resolve(Response.json({ can_make: true, engine_ready: true, engine_state: "ready", sound_model: false, can_make_sound: true, limits: { min_seconds: 10, max_seconds: 240 }, file_effects: false, tiers: ["standard"] }));
    if (url === "/api/music/songs/draft") return Promise.resolve(Response.json(sheet));
    if (url === "/api/music/songs/plan") return Promise.resolve(Response.json({ seconds: 70, max_seconds: 240, cut_lines: 2, cut: true }));
    if (url.startsWith("/api/music/styles") || url === "/api/music/bands") return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({}, { status: 404 }));
  }) as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

function Harness({ initialTags = [] as string[] }) {
  const [tags, setTags] = useState(initialTags);
  return <MemoryRouter><ToastProvider><MusicComposer tags={tags} onTags={setTags} onMade={() => {}} /></ToastProvider></MemoryRouter>;
}
const open = async (view: ReturnType<typeof renderWithQueryClient>) => {
  // PAR5a: the Custom fields are always shown; there is no row to open.
  await view.findByRole("button", { name: "Write it for me" });
};
const typeIdea = (view: ReturnType<typeof renderWithQueryClient>, value: string) => fireEvent.change(view.getByLabelText("Describe your song"), { target: { value } });
const songCalls = () => calls.filter((call) => call.url === "/api/music/songs");
const value = (view: ReturnType<typeof renderWithQueryClient>, label: string) => (view.getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement).value;

describe("Create writes the sheet before it makes the song", () => {
  test("Write it for me fills the fields, shows the note, and starts no song", async () => {
    const view = renderWithQueryClient(<Harness />); await open(view);
    typeIdea(view, "a song about a paper boat");
    fireEvent.click(view.getByRole("button", { name: "Write it for me" }));
    expect(await view.findByTestId("music-draft-note")).toBeTruthy();
    expect(view.getByText("Written for you. Edit anything, then press Make.")).toBeTruthy();
    expect(value(view, "Lyrics")).toBe(SHEET.lyrics); expect(value(view, "Title")).toBe("Paper Boat");
    expect(view.getByTestId("song-bpm-value").textContent).toBe("90");
    expect(view.getByRole("button", { name: "English" })).toBeTruthy();
    const draft = calls.find((call) => call.url === "/api/music/songs/draft")!;
    expect(draft.method).toBe("POST"); expect(JSON.parse(draft.body)).toEqual({ idea: "a song about a paper boat" });
    expect(songCalls()).toHaveLength(0);
  });
  test("the lyric-structure chips are 44 px tall touch chips (POL2)", async () => {
    const view = renderWithQueryClient(<Harness />); await open(view);
    const chip = view.getAllByRole("button").find((one) => one.textContent === "[Verse]");
    expect(chip).toBeTruthy();
    expect(chip!.className).toContain("h-11");
  });
  test("the composer uses the bar's stickySubmit, so Make stays reachable on a phone while the long Custom form is scrolled (U2-7)", async () => {
    const view = renderWithQueryClient(<Harness />); await open(view);
    expect(view.container.querySelector('[data-slot="prompt-bar-sticky-host"]')).not.toBeNull();
  });
  test("Surprise me sends an empty idea with a seed", async () => {
    const view = renderWithQueryClient(<Harness />); await open(view);
    fireEvent.click(view.getByRole("button", { name: "Surprise me" }));
    await view.findByTestId("music-draft-note");
    const body = JSON.parse(calls.find((call) => call.url === "/api/music/songs/draft")!.body) as { idea: string; theme_seed: string };
    expect(body.idea).toBe(""); expect(body.theme_seed.length).toBeGreaterThan(3); expect(songCalls()).toHaveLength(0);
  });
  test("Undo puts the earlier fields back and the note goes away", async () => {
    const view = renderWithQueryClient(<Harness initialTags={["Soul"]} />); await open(view);
    typeIdea(view, "a song about a paper boat");
    fireEvent.change(view.getByLabelText("Title"), { target: { value: "My own" } });
    fireEvent.click(view.getByRole("button", { name: "Write it for me" }));
    await view.findByTestId("music-draft-note");
    expect(value(view, "Title")).toBe("Paper Boat");
    fireEvent.click(view.getByRole("button", { name: "Undo" }));
    expect(value(view, "Title")).toBe("My own"); expect(value(view, "Lyrics")).toBe("");
    expect(view.getByTestId("song-bpm-value").textContent).toBe("Auto");
    expect(view.queryByTestId("music-draft-note")).toBeNull();
    expect(songCalls()).toHaveLength(0);
  });
  test("the first edit of the words ends the note", async () => {
    const view = renderWithQueryClient(<Harness />); await open(view);
    typeIdea(view, "a song about a paper boat");
    fireEvent.click(view.getByRole("button", { name: "Write it for me" }));
    await view.findByTestId("music-draft-note");
    fireEvent.change(view.getByLabelText("Lyrics"), { target: { value: "[Verse]\nmine" } });
    expect(view.queryByTestId("music-draft-note")).toBeNull();
  });
  test("an instrumental draft turns the instrumental chip on, and Undo turns it back off", async () => {
    sheet = { ...SHEET, instrumental: true, lyrics: "[Instrumental]" };
    const view = renderWithQueryClient(<Harness />); await open(view);
    typeIdea(view, "calm piano");
    fireEvent.click(view.getByRole("button", { name: "Write it for me" }));
    await view.findByTestId("music-draft-note");
    expect((view.getByLabelText("Lyrics") as HTMLTextAreaElement).disabled).toBe(true);
    fireEvent.click(view.getByRole("button", { name: "Undo" }));
    expect((view.getByLabelText("Lyrics") as HTMLTextAreaElement).disabled).toBe(false);
  });
  test("a writer failure shows its line and changes nothing", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => String(input) === "/api/music/songs/draft" ? Promise.resolve(Response.json({ error: "Home could not write that. Try again or write your own." }, { status: 422 })) : real(input, init)) as typeof fetch;
    const view = renderWithQueryClient(<Harness />); await open(view);
    typeIdea(view, "a song about a paper boat");
    fireEvent.click(view.getByRole("button", { name: "Write it for me" }));
    expect(await view.findByText("Home could not write that. Try again or write your own.")).toBeTruthy();
    expect(view.queryByTestId("music-draft-note")).toBeNull(); expect(value(view, "Lyrics")).toBe("");
  });
});

describe("advice around the fields", () => {
  test("style suggestions are listed when opened and never switch Make off", async () => {
    const view = renderWithQueryClient(<Harness initialTags={["no cowbells"]} />); await open(view);
    typeIdea(view, "a song about rain");
    const trigger = view.getByRole("button", { name: /^Style suggestions \(\d+\)$/ });
    expect(view.queryByText("Add a tempo, such as 90 BPM.")).toBeNull();
    fireEvent.click(trigger);
    expect(await view.findByText("Add a tempo, such as 90 BPM.")).toBeTruthy();
    expect(view.getByText("Start with the language, such as Spanish.")).toBeTruthy();
    const make = view.getByRole("button", { name: /^Make a song$/ });
    expect(make.hasAttribute("disabled") || make.getAttribute("aria-disabled") === "true").toBe(false);
    fireEvent.click(make);
    await waitFor(() => expect(songCalls()).toHaveLength(1));
    expect(JSON.parse(songCalls()[0]!.body).idea).toBe("a song about rain Style: no cowbells.");
  });
  test("the fit line follows the words, and says how many lines are cut", async () => {
    const view = renderWithQueryClient(<Harness />); await open(view);
    expect(view.queryByTestId("music-fit-line")).toBeNull();
    fireEvent.change(view.getByLabelText("Lyrics"), { target: { value: "[Verse]\nline one\nline two" } });
    expect((await view.findByTestId("music-fit-line", {}, { timeout: 3000 })).textContent).toBe("Fits in 1:10. 2 lines will be cut.");
    const plan = calls.filter((call) => call.url === "/api/music/songs/plan");
    expect(plan).toHaveLength(1); expect(songCalls()).toHaveLength(0);
    fireEvent.change(view.getByLabelText("Lyrics"), { target: { value: "" } });
    await waitFor(() => expect(view.queryByTestId("music-fit-line")).toBeNull());
  });
  test("an instrumental has no fit line", async () => {
    sheet = { ...SHEET, instrumental: true, lyrics: "[Instrumental]" };
    const view = renderWithQueryClient(<Harness />); await open(view);
    typeIdea(view, "calm piano");
    fireEvent.click(view.getByRole("button", { name: "Write it for me" })); await view.findByTestId("music-draft-note");
    expect(view.queryByTestId("music-fit-line")).toBeNull();
  });
});
