// MP-U4: the details pane keeps four primary actions, the rest in a menu, the lyrics in a framed block, and asks for nothing it does not need.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { cleanup, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { MusicCard } from "@/lib/musicApi";
import type { MusicPlayer } from "@/shell/music/musicPlayer";
import { SongDetails } from "./MusicSongDetails";

let baseFetch: typeof fetch;
let calls: string[];
const song = {
  id: "mus-1", title: "Neon Rain", state: "done", progress: 1, current_id: "v1", length: "short",
  versions: [{ id: "v1", label: "Version 1", url: "/f/1", has_file: true, media_type: "audio/mp4" }, { id: "v2", label: "Version 2", url: "/f/2", has_file: true, media_type: "audio/mp4" }],
  timed_lyrics: [{ t: 0, line: "First line", section: null }, { t: 4, line: "Second line", section: null }],
} as unknown as MusicCard;
let seeks: number[];
const player = { track: null, queue: [], playing: false, toggle: () => {}, seek: (seconds: number) => { seeks.push(seconds); }, play: () => {} } as unknown as MusicPlayer;

beforeEach(() => {
  calls = []; seeks = []; baseFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(url);
    if (url.startsWith("/api/music/jobs/mus-1")) return Promise.resolve(Response.json(song));
    if (url === "/api/music/score/status") return Promise.resolve(Response.json({ installed: true }));
    return Promise.resolve(Response.json({}));
  }) as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = baseFetch; });

const openMenu = (trigger: HTMLElement) => { fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" }); };
const show = () => renderWithQueryClient(<ToastProvider><MemoryRouter><SongDetails id="mus-1" player={player} remix={false} onDelete={() => {}} onLikeThis={() => {}} onVideo={() => {}} /></MemoryRouter></ToastProvider>);

describe("song details", () => {
  test("compares another version and chooses it from AudioCompare", async () => {
    const view = show();
    await view.findByTestId("music-song-actions");
    expect(view.queryByRole("radiogroup", { name: "Version to hear" })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Compare" }));
    expect(await view.findByRole("radiogroup", { name: "Version to hear" })).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Mark as preferred take" }));
    await view.findByRole("button", { name: "Compare" });
    expect(calls.some((url) => url === "/api/music/jobs/mus-1/use")).toBe(true);
  });
  test("Make it again exactly calls the rerender route for the shown version", async () => {
    const view = show();
    await view.findByTestId("music-song-actions");
    openMenu(await view.findByRole("button", { name: "More about Neon Rain" }));
    fireEvent.click(await view.findByText("Make it again exactly"));
    await view.findByText("Making it again. The new version appears here when it is ready.");
    expect(calls).toContain("/api/music/jobs/mus-1/rerender");
  });
  test("Rename in the More menu edits the title in place and posts it, without a new version (PAR8a)", async () => {
    const view = show();
    await view.findByTestId("music-song-actions");
    openMenu(await view.findByRole("button", { name: "More about Neon Rain" }));
    fireEvent.click(await view.findByText("Rename"));
    const field = await view.findByLabelText("Song title") as HTMLInputElement;
    expect(field.value).toBe("Neon Rain");
    fireEvent.change(field, { target: { value: "Neon Snow" } });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await view.findByRole("heading", { name: "Neon Rain" });
    expect(calls).toContain("/api/music/jobs/mus-1/rename");
  });
  test("a version's Download link uses the same large icon target as its Play button (U4-5)", async () => {
    const view = show();
    const download = await view.findByRole("link", { name: "Download Version 2" });
    expect(download.closest("[data-size]")?.getAttribute("data-size") ?? download.getAttribute("data-size")).toBe("icon");
  });
  test("version Play uses the large icon target", async () => {
    const view = show();
    const play = await view.findByRole("button", { name: "Play Version 2" });
    expect(play.getAttribute("data-size")).toBe("icon");
  });

  test("shows four primary actions and the rest in the menu", async () => {
    const view = show();
    const actions = await view.findByTestId("music-song-actions");
    const names = Array.from(actions.querySelectorAll("a, button")).map((one) => one.textContent?.trim());
    expect(names).toEqual(["Open in Studio", "Remix", "Download", "Share", "More ways to use this song"]);
    expect(view.queryByText("Extract stems")).toBeNull();
    openMenu(await view.findByRole("button", { name: "More ways to use this song" }));
    expect(await view.findByText("Extract stems")).toBeTruthy();
    expect(view.getByText("Get the score")).toBeTruthy();
    expect(view.getByText("Use in a video")).toBeTruthy();
  });

  test("the details sheet cover is a centered square with a bounded width", async () => {
    const view = renderWithQueryClient(<ToastProvider><MemoryRouter><SongDetails id="mus-1" player={player} remix={false} onClose={() => {}} onDelete={() => {}} onLikeThis={() => {}} onVideo={() => {}} /></MemoryRouter></ToastProvider>);
    await view.findByTestId("music-song-actions");
    const cover = view.container.querySelector(".aspect-square");
    expect(cover?.className).toContain("max-w-80");
    expect(cover?.className).toContain("self-center");
  });

  test("shows what the person asked, then the style it was made from", async () => {
    const asked = { ...song, asked: "a gentle song about rain", description: "folk pop, warm, acoustic guitar" } as unknown as MusicCard;
    const keep = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => (typeof input === "string" ? input : input.toString()).startsWith("/api/music/jobs/mus-1") ? Promise.resolve(Response.json(asked)) : keep(input, init)) as typeof fetch;
    const view = show();
    const line = await view.findByTestId("music-song-asked");
    expect(line.textContent).toContain("You asked: a gentle song about rain");
    expect(line.textContent).toContain("Made from: folk pop, warm, acoustic guitar");
  });

  test("shows no asked line when the song has none", async () => {
    const view = show();
    await view.findByTestId("music-song-actions");
    expect(view.queryByTestId("music-song-asked")).toBeNull();
  });

  test("lyrics sit in a bordered block", async () => {
    const view = show();
    await view.findByTestId("music-song-actions");
    const list = await view.findByRole("list", { name: "Lyrics" });
    expect(list.parentElement!.classList.contains("border")).toBe(true);
  });

  test("clicking a timed line seeks to its time", async () => {
    const view = show();
    fireEvent.click(await view.findByText("Second line"));
    expect(seeks).toEqual([4]);
  });

  test("no request to /api/files/mus-1 on open", async () => {
    const view = show();
    await view.findByTestId("music-song-actions");
    expect(calls.some((url) => url.startsWith("/api/files/mus-1"))).toBe(false);
  });
});
