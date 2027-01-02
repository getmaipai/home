// UI brief U5: the Music bar shows the song's real cover, a speed control, Download and Shortcuts; the bar clears the right pane; the
// expanded player has like, queue and a phone Close; the EQ rows stay one line; the queue offers something to do.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { MusicPlayerBar } from "./MusicPlayerBar";
import { musicPaneTabs } from "./MusicQueuePane";
import { musicPlayer } from "./musicPlayer";
import { musicPane, QUEUE_TAB } from "./musicPane";

const realMatchMedia = window.matchMedia;
const realCanPlayType = HTMLMediaElement.prototype.canPlayType;
const realFetch = globalThis.fetch;
const realAudioContext = (window as unknown as { AudioContext?: unknown }).AudioContext;
const stubMedia = (phone: boolean) => {
  window.matchMedia = ((query: string) => ({ matches: phone && query.includes("max-width: 639.98px"), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
};
beforeEach(() => { HTMLMediaElement.prototype.canPlayType = () => "probably"; localStorage.clear(); });
afterEach(() => {
  cleanup(); musicPlayer.stop(); musicPane.setHosted(false); musicPane.release();
  window.matchMedia = realMatchMedia; HTMLMediaElement.prototype.canPlayType = realCanPlayType; globalThis.fetch = realFetch;
  (window as unknown as { AudioContext?: unknown }).AudioContext = realAudioContext;
  musicPlayer.setRate(1);
});

const song = { key: "s1", url: "/a/s1", title: "Pancakes", subtitle: "Sage", mediaId: "m1", state: "done" as const, hasFile: true, mediaType: "audio/mp4", lyrics: "la la la" };
const second = { ...song, key: "s2", url: "/a/s2", title: "Waffles", mediaId: "m2" };
const providers = (children: React.ReactNode) => <QueryClientProvider client={createQueryClient()}><TooltipProvider><ToastProvider><MemoryRouter>{children}</MemoryRouter></ToastProvider></TooltipProvider></QueryClientProvider>;
const mount = () => render(providers(<MusicPlayerBar />));
const bar = (view: ReturnType<typeof mount>) => view.container.querySelector<HTMLElement>('[data-testid="music-player-bar"]')!;
const body = () => document.body;
const byLabel = (root: ParentNode, label: string) => root.querySelector<HTMLElement>(`[aria-label="${label}"]`);

describe("cover", () => {
  test("falls back to the card cover", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return new Response(JSON.stringify({ id: "s1", title: "Pancakes", state: "done", cover_url: "/covers/s1.png", versions: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const view = mount();
    act(() => musicPlayer.toggle({ ...song, songId: "s1", artworkUrl: null }, [{ ...song, songId: "s1", artworkUrl: null }]));
    await waitFor(() => expect(view.container.querySelector('img[src*="/covers/s1.png"]')).not.toBeNull());
    expect(asked.some((url) => url.includes("/api/music/jobs/s1"))).toBe(true);
  });

  test("a track that already has artwork does not ask for the card", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => { asked.push(String(input)); return new Response("{}", { status: 200 }); }) as typeof fetch;
    const view = mount();
    act(() => musicPlayer.toggle({ ...song, songId: "s1", artworkUrl: "/own.png" }));
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(asked.some((url) => url.includes("/api/music/jobs/s1"))).toBe(false);
    expect(view.container.querySelector('img[src*="/own.png"]')).not.toBeNull();
  });
});

describe("bar shell", () => {
  test("sets and clears --music-bar-h", () => {
    const view = mount();
    expect(document.documentElement.style.getPropertyValue("--music-bar-h")).toBe("");
    act(() => musicPlayer.toggle(song, [song]));
    expect(document.documentElement.style.getPropertyValue("--music-bar-h")).toMatch(/^\d+(\.\d+)?px$/);
    act(() => musicPlayer.stop());
    expect(document.documentElement.style.getPropertyValue("--music-bar-h")).toBe("");
    view.unmount();
  });

  test("insets the bar 22rem when the pane hosts Queue", () => {
    const view = mount();
    act(() => musicPlayer.toggle(song, [song]));
    expect(bar(view).style.insetInlineEnd).toBe("");
    act(() => { musicPane.setHosted(true); musicPane.request(QUEUE_TAB); });
    expect(bar(view).style.insetInlineEnd).toBe("22rem");
    act(() => musicPane.release());
    expect(bar(view).style.insetInlineEnd).toBe("");
  });

  test("beside the pane the bar drops its secondary controls so the cover and title keep room (PAR2)", () => {
    const view = mount();
    act(() => musicPlayer.toggle(song, [song]));
    expect(byLabel(view.container, "Playback speed")).not.toBeNull();
    act(() => { musicPane.setHosted(true); musicPane.request(QUEUE_TAB); });
    expect(byLabel(view.container, "Playback speed")).toBeNull();
    expect(view.container.querySelector('[aria-label^="Close player"]')).not.toBeNull();
    act(() => musicPane.release());
    expect(byLabel(view.container, "Playback speed")).not.toBeNull();
  });

  test("the pending bar is inset too", () => {
    const view = mount();
    act(() => { musicPane.setHosted(true); musicPane.request(QUEUE_TAB); musicPlayer.showPending({ key: "p", title: "Pending", artworkUrl: null }); });
    expect(bar(view).style.insetInlineEnd).toBe("22rem");
  });
});

describe("speed, download, shortcuts, icons", () => {
  test("speed chips set playbackRate and Reset restores 1", () => {
    const view = mount();
    act(() => musicPlayer.toggle(song, [song]));
    const trigger = byLabel(view.container, "Playback speed")!;
    expect(trigger.textContent).toContain("1x");
    fireEvent.click(trigger);
    fireEvent.click([...body().querySelectorAll("button")].find((one) => one.textContent === "1.5x")!);
    expect(musicPlayer.element().playbackRate).toBe(1.5);
    expect(musicPlayer.rate()).toBe(1.5);
    expect(localStorage.getItem("music.rate")).toContain("1.5");
    expect(byLabel(view.container, "Playback speed")!.textContent).toContain("1.5x");
    fireEvent.click([...body().querySelectorAll("button")].find((one) => one.textContent === "Reset")!);
    expect(musicPlayer.element().playbackRate).toBe(1);
  });

  test("the saved speed applies to the next song", () => {
    const view = mount();
    act(() => musicPlayer.toggle(song, [song, second]));
    act(() => musicPlayer.setRate(1.25));
    act(() => musicPlayer.toggle(second, [song, second]));
    expect(musicPlayer.element().playbackRate).toBe(1.25);
    expect(musicPlayer.element().defaultPlaybackRate).toBe(1.25);
    view.unmount();
  });

  test("Download links the song file and Shortcuts opens the dialog", () => {
    const view = mount();
    act(() => musicPlayer.toggle(song, [song]));
    const download = byLabel(view.container, "Download") as HTMLAnchorElement;
    expect(download.tagName).toBe("A");
    expect(download.getAttribute("href")).toBe("/a/s1");
    expect(download.hasAttribute("download")).toBe(true);
    fireEvent.click(byLabel(view.container, "Shortcuts")!);
    expect(body().textContent).toContain("Keyboard shortcuts");
  });

  test("Equalizer and Studio icons differ", () => {
    (window as unknown as { AudioContext: unknown }).AudioContext = class {};
    const view = mount();
    act(() => musicPlayer.toggle({ ...song, songId: "s1", artworkUrl: "/x.png" }));
    fireEvent.click(view.container.querySelector('[data-testid="music-bar-lyrics"]')!);
    const studio = body().querySelector('[data-music-expanded] [data-testid="music-bar-studio"] svg')!;
    const eq = byLabel(body(), "Equalizer")!.querySelector("svg")!;
    expect(studio.getAttribute("class")).not.toBe(eq.getAttribute("class"));
    expect(studio.getAttribute("class")).toContain("external-link");
    expect(eq.getAttribute("class")).toContain("sliders-horizontal");
  });
});

describe("expanded player", () => {
  const expand = (view: ReturnType<typeof mount>) => { act(() => musicPlayer.toggle({ ...song, artworkUrl: "/x.png" })); fireEvent.click(view.container.querySelector('[data-testid="music-bar-lyrics"]')!); };

  test("has like and queue, and Queue closes the player", () => {
    stubMedia(false);
    const view = mount();
    expand(view);
    expect(body().querySelector("[data-slot=player-like]")).not.toBeNull();
    const queue = body().querySelector<HTMLElement>("[data-slot=player-queue]");
    expect(queue).not.toBeNull();
    expect(body().querySelector("[data-music-expanded]")).not.toBeNull();
    fireEvent.click(queue!);
    expect(body().querySelector("[data-music-expanded]")).toBeNull();
  });

  test("the phone Now playing sheet is the kit's own full sheet with its Close button, one dark theme", () => {
    stubMedia(true);
    const view = mount();
    expand(view);
    const sheet = body().querySelector<HTMLElement>("[data-music-expanded]")!;
    expect(sheet).not.toBeNull();
    expect(sheet.classList.contains("dark")).toBe(true);
    expect(sheet.querySelector('[data-slot="player"]')).not.toBeNull();
    const close = sheet.querySelector<HTMLElement>('[data-slot="player-close"]');
    expect(close).toBeTruthy();
    expect(sheet.querySelector('[data-slot="drawer-title"]')).toBeNull();
    fireEvent.click(close!);
    expect(body().querySelector("[data-music-expanded]")).toBeNull();
  });

  test("the phone sheet's speed control opens speed chips (48 px buttons), not a menu (K6-1)", () => {
    stubMedia(true);
    const view = mount();
    expand(view);
    const sheet = body().querySelector<HTMLElement>("[data-music-expanded]")!;
    const trigger = sheet.querySelector<HTMLElement>('[aria-label^="Playback speed"]')!;
    expect(trigger).not.toBeNull();
    fireEvent.click(trigger);
    const panel = body().querySelector('[data-slot="player-rate-chips"]');
    expect(panel).not.toBeNull();
    const chip = Array.from(panel!.querySelectorAll<HTMLElement>("button")).find((one) => one.textContent?.trim() === "1.5x")!;
    expect(chip.className).toContain("min-h-12");
    fireEvent.click(chip);
    expect(musicPlayer.rate()).toBe(1.5);
  });

  test("the expanded player has a labeled Visualizer control (PAR3a)", () => {
    stubMedia(true);
    const view = mount();
    expand(view);
    const sheet = body().querySelector<HTMLElement>("[data-music-expanded]")!;
    expect(sheet.querySelector('[aria-label^="Visualizer"]')).not.toBeNull();
  });

  test("the desktop dialog keeps the page's theme", () => {
    stubMedia(false);
    const view = mount();
    expand(view);
    expect(body().querySelector<HTMLElement>("[data-music-expanded]")!.classList.contains("dark")).toBe(false);
  });
});

// UF1: a popover inside a `.dark` scope (the speed menu of the phone sheet) took its text from the dark scope but its surface from `:root`,
// because the kit declares `--elev-*-bg: var(--popover)` only on `:root, body` and a custom property resolves where it is declared. Home's
// token overlay re-declares them in `.dark`, so the surface follows the scope (the kit's own fix belongs in commons ui/src/tokens.css).
describe("dark scope surfaces", () => {
  test("shell/tokens.css re-declares every elevation surface under .dark", () => {
    const css = readFileSync(fileURLToPath(new URL("../tokens.css", import.meta.url)), "utf8");
    const block = [...css.matchAll(/\n\.dark\s*\{([^}]*)\}/g)].map((one) => one[1]).join("\n");
    for (const level of ["1", "2", "3", "4"]) expect(block).toContain(`--elev-${level}-bg:`);
    expect(block).toContain("--elev-3-bg: var(--popover)");
    expect(block).toContain("--elev-1-bg: var(--surface-card)");
  });
});

describe("EQ popover", () => {
  const openEq = () => {
    (window as unknown as { AudioContext: unknown }).AudioContext = class {};
    const view = mount();
    act(() => musicPlayer.toggle({ ...song, artworkUrl: "/x.png" }));
    fireEvent.click(view.container.querySelector('[data-testid="music-bar-lyrics"]')!);
    fireEvent.click(byLabel(body(), "Equalizer")!);
    return view;
  };
  const saved = () => JSON.parse(localStorage.getItem("music.player.eq") ?? "null") as { preset: string; gains: number[]; preampDb: number };

  test("the popover renders the kit Equalizer: ten one-line bands, the preamp, the presets menu", () => {
    openEq();
    const eq = body().querySelector("[data-slot=equalizer]")!;
    expect(eq).not.toBeNull();
    expect(eq.querySelectorAll("[data-eq-band]")).toHaveLength(10);
    const readout = eq.querySelector("[data-eq-value]")!;
    expect(readout.textContent).toBe("0 dB");
    expect(readout.className).toContain("whitespace-nowrap");
    expect(eq.querySelector("[data-eq-band]")!.className).toContain("min-h-12");
    expect(eq.querySelector("[data-eq-preamp-value]")!.textContent).toBe("0 dB");
    expect(byLabel(eq, "Equalizer preset")).not.toBeNull();
    // U5-5: the rows are taller than a short window, so the panel scrolls inside the space the popover has instead of running off the top.
    const panel = eq.closest("[data-slot=popover-content]")!.querySelector<HTMLElement>(".w-80")!;
    expect(panel.className).toContain("overflow-y-auto");
    // Rule 9: the kit Element is used as shipped, with no wrapper around it and no className on it.
    expect(eq.parentElement).toBe(panel);
  });

  test("moving a band or the preamp saves the same EqSettings shape", () => {
    openEq();
    fireEvent.keyDown(body().querySelector('[aria-label="EQ 1 kHz, gain in decibels"]')!, { key: "ArrowRight" });
    expect(saved().gains[5]).toBe(0.5);
    expect(saved().gains).toHaveLength(10);
    fireEvent.keyDown(body().querySelector('[aria-label="Preamp, gain in decibels"]')!, { key: "ArrowLeft" });
    expect(saved().preampDb).toBe(-0.5);
    expect(Object.keys(saved()).sort()).toEqual(["gains", "preampDb", "preset"]);
  });
});

describe("queue pane", () => {
  const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
  const queueTab = () => musicPaneTabs()[0]!.content;
  const mountQueue = () => render(providers(<>{queueTab()}<Where /></>));

  test("empty queue offers Browse songs", () => {
    const view = mountQueue();
    expect(view.container.textContent).toContain("Nothing is playing. Pick a song and it lines up here.");
    fireEvent.click([...view.container.querySelectorAll("button")].find((one) => one.textContent === "Browse songs")!);
    expect(view.getByTestId("where").textContent).toBe("/apps/audio");
  });

  test("two songs show Clear queue and Save as playlist, and there is no options menu", () => {
    act(() => musicPlayer.toggle(song, [song, second]));
    const view = mountQueue();
    const names = [...view.container.querySelectorAll("button")].map((one) => one.textContent);
    expect(names).toContain("Clear queue");
    expect(names).toContain("Save as playlist");
    expect(byLabel(view.container, "Queue options")).toBeNull();
  });

  test("one song shows neither button", () => {
    act(() => musicPlayer.toggle(song, [song]));
    const view = mountQueue();
    const names = [...view.container.querySelectorAll("button")].map((one) => one.textContent);
    expect(names).not.toContain("Clear queue");
    expect(names).not.toContain("Save as playlist");
  });
});

describe("online music radio", () => {
  test("the player bar starts radio for the current online song", async () => {
    const online = { ...song, key: "ytm:aaaaaaaaaaa", mediaId: "ytm:aaaaaaaaaaa", url: "/api/plugins/audio/youtube-music/stream/aaaaaaaaaaa" };
    act(() => musicPlayer.toggle(online, [online]));
    const view = mount();
    const button = view.getByTestId("music-bar-radio");
    expect(button.getAttribute("aria-label")).toBe("Start radio");
    expect(button.title).toBe("Start radio");
  });
});

describe("an online song", () => {
  test("Watch video pauses and opens the video at the same second", () => {
    let at = "";
    const Where = () => { const where = useLocation(); at = where.pathname + where.search; return null; };
    const view = render(providers(<><MusicPlayerBar /><Where /></>));
    const online = { ...song, mediaId: "ytm:aaaaaaaaaaa" };
    act(() => musicPlayer.toggle(online, [online]));
    fireEvent.click(view.container.querySelector('[data-testid="music-bar-lyrics"]')!);
    const button = body().querySelector<HTMLElement>('[data-testid="music-bar-video"]');
    expect(button).not.toBeNull();
    fireEvent.click(button!);
    expect(at).toBe("/apps/video/youtube-watch?id=aaaaaaaaaaa&t=0&from=music");
    // On that video the song bar gives way to one button back.
    expect(view.container.querySelector('[data-testid="music-player-bar"]')).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Back to audio" }));
    expect(at).not.toContain("youtube-watch");
    expect(view.container.querySelector('[data-testid="music-player-bar"]')).not.toBeNull();
  });

  test("shows the person-started lyrics lookup and 15/30 second controls", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => { asked.push(String(input)); return new Response(JSON.stringify({ lookup: "found", lyrics: "A line", timed_lyrics: [{ t: 0, line: "A line" }] }), { status: 200, headers: { "content-type": "application/json" } }); }) as typeof fetch;
    const view = mount();
    const online = { ...song, mediaId: "ytm:aaaaaaaaaaa", key: "ytm:aaaaaaaaaaa", url: "/api/plugins/audio/youtube-music/stream/aaaaaaaaaaa", lyrics: undefined };
    act(() => musicPlayer.toggle(online, [online]));
    const back = body().querySelector<HTMLElement>('[data-testid="music-bar-back-15"]');
    const forward = body().querySelector<HTMLElement>('[data-testid="music-bar-forward-30"]');
    expect(back).not.toBeNull(); expect(forward).not.toBeNull();
    const element = document.querySelector("audio")!;
    Object.defineProperty(element, "currentTime", { configurable: true, writable: true, value: 60 });
    fireEvent.click(back!); expect(element.currentTime).toBe(45);
    fireEvent.click(forward!); expect(element.currentTime).toBe(75);
    fireEvent.click(view.getByTestId("music-bar-lookup-lyrics")!);
    await waitFor(() => expect(asked.some((url) => url.includes("/api/plugins/audio/actions/lyrics"))).toBe(true));
  });
});
