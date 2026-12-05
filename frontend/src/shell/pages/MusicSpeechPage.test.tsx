import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MusicSpeechPage } from "./MusicSpeechPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

let originalFetch: typeof fetch;
let calls: Array<{ url: string; method: string; body: string }>;

beforeEach(() => {
  calls = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, method: init?.method ?? "GET", body: String(init?.body ?? "") });
    if (url === "/api/voiceover/options") return Promise.resolve(Response.json({ voices: [{ id: "preset-a", label: "Preset A", kind: "preset", engine: "fish-audio-drama-3", tags: ["whispers"], gender: "female", language: "en" }, { id: "preset-b", label: "Preset B", kind: "preset", engine: "fish-audio-drama-3", tags: ["whispers"], gender: "male", language: "en" }, { id: "clip-c", label: "Grandma", kind: "clip", engine: "chatterbox-turbo", tags: [] }] }));
    if (url === "/api/voice/voices/preset-a/preview" && init?.method === "POST") return Promise.resolve(new Response(new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" })));
    if (url === "/api/music/speeches" && init?.method === "POST") return Promise.resolve(Response.json({ id: "speech-1" }));
    if (url === "/api/music/speeches") return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({}));
  }) as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

describe("MusicSpeechPage", () => {
  test("shows the voiceover empty state when there are no speeches", async () => {
    const view = renderWithQueryClient(<MusicSpeechPage />);
    expect(await view.findByText("No voiceovers yet. Write a line above and press Make speech to hear it.")).toBeTruthy();
  });

  test("the page scrolls on its own and clears the phone tab bar, so the empty state can be reached", async () => {
    const view = renderWithQueryClient(<MusicSpeechPage />);
    const page = await view.findByTestId("music-speech-page");
    expect(page.className).toContain("overflow-y-auto");
    expect(page.className).toContain("pb-24");
  });

  test("lists voices with a play button per row and no native audio", async () => {
    const view = renderWithQueryClient(<MusicSpeechPage />);
    expect(await view.findByRole("button", { name: "Play Preset A" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Play Preset B" })).toBeTruthy();
    expect(view.getByText("Household voice")).toBeTruthy();
    expect(document.querySelector("audio[controls]")).toBeNull();
    expect(view.queryByRole("button", { name: "Play voice sample" })).toBeNull();
  });

  test("search narrows the list", async () => {
    const view = renderWithQueryClient(<MusicSpeechPage />);
    await view.findByRole("button", { name: "Play Preset A" });
    fireEvent.change(view.getByLabelText("Search voices"), { target: { value: "pre" } });
    expect(view.queryByRole("button", { name: "Play Grandma" })).toBeNull();
    expect(view.getByRole("button", { name: "Play Preset B" })).toBeTruthy();
    fireEvent.change(view.getByLabelText("Search voices"), { target: { value: "zzz" } });
    expect(view.getByText("No voice matches that search. Clear the search to see all voices.")).toBeTruthy();
  });

  test("pressing play fetches the preview and shows the Player", async () => {
    const view = renderWithQueryClient(<MusicSpeechPage />);
    fireEvent.click(await view.findByRole("button", { name: "Play Preset A" }));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/voice/voices/preset-a/preview" && call.method === "POST")).toBe(true));
    expect(await view.findByText("Sample: Preset A")).toBeTruthy();
    expect(document.querySelector("audio[controls]")).toBeNull();
  });

  test("a row press selects that voice and it is the one submitted", async () => {
    const view = renderWithQueryClient(<MusicSpeechPage />);
    fireEvent.click(await view.findByRole("button", { name: "Preset B" }));
    expect(view.getByText("Selected")).toBeTruthy();
    fireEvent.change(view.getByLabelText("Script"), { target: { value: "Hi." } });
    fireEvent.click(view.getByRole("button", { name: "Make speech" }));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/music/speeches" && call.method === "POST")).toBe(true));
    expect(JSON.parse(calls.find((call) => call.url === "/api/music/speeches" && call.method === "POST")!.body).voice).toBe("preset-b");
  });

  test("submits the script, selected preset and delivery description", async () => {
    const view = renderWithQueryClient(<MusicSpeechPage />);
    fireEvent.change(await view.findByLabelText("Script"), { target: { value: "Welcome home." } });
    fireEvent.change(view.getByLabelText("Delivery"), { target: { value: "whisper softly" } });
    fireEvent.click(view.getByRole("button", { name: "Make speech" }));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/music/speeches" && call.method === "POST")).toBe(true));
    expect(JSON.parse(calls.find((call) => call.url === "/api/music/speeches" && call.method === "POST")!.body)).toEqual({ script: "Welcome home.", voice: "preset-a", delivery: "whisper softly" });
  });
});
