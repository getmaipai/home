// Brief 04: below the lg breakpoint the Music bar keeps only cover, title, play, next and close, with a 2 px progress line; no Previous on a phone.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { MusicPlayerBar } from "./MusicPlayerBar";
import { musicPlayer } from "./musicPlayer";

const realMatchMedia = window.matchMedia;
const realCanPlayType = HTMLMediaElement.prototype.canPlayType;
const stubMedia = (phone: boolean) => {
  window.matchMedia = ((query: string) => ({ matches: phone && query.includes("max-width: 639.98px"), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
};
beforeEach(() => { HTMLMediaElement.prototype.canPlayType = () => "probably"; });
afterEach(() => { cleanup(); musicPlayer.stop(); window.matchMedia = realMatchMedia; HTMLMediaElement.prototype.canPlayType = realCanPlayType; });

const song = { key: "s1", url: "/a/s1", title: "Pancakes", subtitle: "Sage", mediaId: "m1", state: "done" as const, hasFile: true, mediaType: "audio/mp4" };
const mount = () => render(<QueryClientProvider client={createQueryClient()}><TooltipProvider><ToastProvider><MemoryRouter><MusicPlayerBar /></MemoryRouter></ToastProvider></TooltipProvider></QueryClientProvider>);

describe("MusicPlayerBar below lg", () => {
  test("on a phone the seek, queue and volume controls sit under a hidden lg:contents wrapper, there is no Previous and a progress line shows", () => {
    stubMedia(true);
    const view = mount();
    act(() => musicPlayer.toggle(song, [song]));
    for (const id of ["music-bar-queue", "music-bar-volume", "music-bar-time"]) {
      const node = view.container.querySelector(`[data-testid="${id}"]`);
      expect(node).not.toBeNull();
      expect(node?.closest(".hidden.lg\\:contents")).not.toBeNull();
    }
    expect(view.container.querySelector('[aria-label="Previous"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="music-bar-progress"]')).not.toBeNull();
  });

  test("off a phone the Previous button stays", () => {
    stubMedia(false);
    const view = mount();
    act(() => musicPlayer.toggle(song, [song]));
    expect(view.container.querySelector('[aria-label="Previous"]')).not.toBeNull();
  });
});
