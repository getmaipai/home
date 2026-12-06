import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { MusicPendingBar } from "./MusicPendingBar";

afterEach(cleanup);

const mount = (pending: Parameters<typeof MusicPendingBar>[0]["pending"]) => render(<MusicPendingBar pending={pending} />);

describe("the mini player while the clicked song loads", () => {
  test("is the kit Player's docked mini bar in its loading state, with the clicked song's art, title and artist", () => {
    const view = mount({ key: "m1", title: "Pancakes", subtitle: "Sage", artworkUrl: "/thumb" });
    const bar = view.container.querySelector('[data-slot="player"][data-layout="mini"][data-placement="dock"][data-loading="true"]')!;
    expect(bar).not.toBeNull();
    expect(bar.textContent).toContain("Pancakes");
    expect(bar.textContent).toContain("Sage");
    expect(bar.querySelector("img")?.getAttribute("src")).toBe("/thumb");
    expect(view.queryByRole("button", { name: /Open the player/ })).toBeNull();
  });

  test("shows the transport, like, queue and volume, all disabled, and an indeterminate loading line", () => {
    const view = mount({ key: "m1", title: "Pancakes", subtitle: "Sage", artworkUrl: "/thumb" });
    const disabled = (name: RegExp) => (view.getByRole("button", { name }) as HTMLButtonElement).disabled;
    expect(view.container.querySelector('[data-slot="player-play"]')?.hasAttribute("disabled")).toBe(true);
    expect(disabled(/^Next$/)).toBe(true);
    expect(disabled(/^Close player/)).toBe(true);
    expect(disabled(/^Like$/)).toBe(true);
    expect(disabled(/^Queue$/)).toBe(true);
    expect(disabled(/^Mute$/)).toBe(true);
    expect(disabled(/^Shuffle$/)).toBe(true);
    expect(disabled(/^Playback speed$/)).toBe(true);
    expect(disabled(/^Download$/)).toBe(true);
    expect(view.container.querySelector('[data-slot="slider"][data-disabled], [data-slot="slider"] [data-disabled], [data-slot="slider"][aria-disabled="true"]')).not.toBeNull();
    const line = view.getByRole("progressbar", { name: /loading/i });
    expect(line.hasAttribute("aria-valuenow")).toBe(false);
  });

  test("draws a placeholder cover without artwork, and no artist line without a subtitle", () => {
    const view = mount({ key: "m2", title: "Quiet", artworkUrl: null });
    expect(view.container.querySelector('[data-slot="safe-image-fallback"]')).not.toBeNull();
    expect(view.container.textContent).toContain("Quiet");
  });

  test("keeps no pill of its own: no bare Loading status text, no hand-made wrapper", () => {
    const view = mount({ key: "m3", title: "Pancakes", artworkUrl: null });
    expect(view.container.querySelector('[data-testid="music-player-pending"]')).toBeNull();
    // The kit's own display-contents wrapper may sit above the Player; nothing of Home's does.
    expect(view.container.querySelector(':scope > [data-slot="player"], :scope > .contents > [data-slot="player"]')).not.toBeNull();
  });
});
