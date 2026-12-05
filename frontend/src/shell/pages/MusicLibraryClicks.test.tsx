// UF1: a click on the body of a song row opens its details (the page says "Open one to play it"), while the play button, the take strip and
// the row's own buttons keep their own jobs; and the empty texts name the button that is really on the page.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { cleanup, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { stubMatchMedia } from "../../../tests/stubMatchMedia";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { MusicLibrary } from "./MusicLibrary";
import { musicPlayer } from "@/shell/music/musicPlayer";
import { readFileSync } from "node:fs";

let baseFetch: typeof fetch;
let cards: unknown[];
const song = { id: "mus-1", title: "Neon Rain", description: "dreamy pop", state: "done", progress: 1, started_at: Date.now(), versions: [{ id: "v1", url: "/f/1", has_file: true, media_type: "audio/mp4" }], current_id: "v1" };

beforeEach(() => {
  stubMatchMedia(); cards = [song]; baseFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "/api/music/jobs") return Promise.resolve(Response.json(cards));
    if (url === "/api/music/sounds") return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({}));
  }) as typeof fetch;
});
afterEach(() => { cleanup(); musicPlayer.stop(); globalThis.fetch = baseFetch; });

const mount = (onSelect: (id: string | null) => void, firstSteps?: string) => renderWithQueryClient(<ToastProvider><MemoryRouter><MusicLibrary selected={null} remix={false} onSelect={onSelect} {...(firstSteps ? { firstSteps } : {})} /></MemoryRouter></ToastProvider>);
const viewSourceForSheetDescription = () => /<span className="sr-only"><DrawerDescription>/.test(readFileSync(new URL("./MusicLibrary.tsx", import.meta.url), "utf8"));

describe("Your songs row click", () => {
  test("clicking the row's empty space or its style line opens the song", async () => {
    const opened: Array<string | null> = [];
    const view = mount((id) => opened.push(id));
    const row = await view.findByTestId("music-song-row");
    fireEvent.click(row);
    expect(opened).toEqual(["mus-1"]);
    fireEvent.click(await view.findByText("dreamy pop"));
    expect(opened).toEqual(["mus-1", "mus-1"]);
  });
  test("each song row says where the song came from (PAR7a)", async () => {
    cards = [song, { ...song, id: "mus-2", title: "Brought in", made_from_file: true }];
    const view = mount(() => {});
    await view.findAllByTestId("music-song-row");
    const chips = (await view.findAllByTestId("music-song-provenance")).map((chip) => chip.textContent);
    expect(chips).toEqual(["Made here", "From your file"]);
  });

  test("the Open button opens the song once, not twice", async () => {
    const opened: Array<string | null> = [];
    const view = mount((id) => opened.push(id));
    fireEvent.click(await view.findByRole("button", { name: "Open Neon Rain" }));
    expect(opened).toEqual(["mus-1"]);
  });
  test("the song sheet description is screen-reader only", async () => {
    expect(viewSourceForSheetDescription()).toBe(true);
  });
  test("the play, like, share and More buttons do not open the song", async () => {
    const opened: Array<string | null> = [];
    const view = mount((id) => opened.push(id));
    await view.findByTestId("music-song-row");
    fireEvent.click(view.getByRole("button", { name: "Play Neon Rain" }));
    fireEvent.click(view.getByRole("button", { name: "Share Neon Rain" }));
    const more = view.getByRole("button", { name: "More about Neon Rain" });
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(more);
    await view.findByRole("menuitem", { name: "Delete song" });
    expect(opened).toEqual([]);
  });
});

describe("Your songs empty text", () => {
  test("names the button that is on the page, not Generate", async () => {
    cards = [];
    const view = mount(() => {});
    const text = await view.findByText(/No songs yet/);
    expect(text.textContent).toContain("press Make a song");
    expect(text.textContent).not.toContain("Generate");
  });
});
