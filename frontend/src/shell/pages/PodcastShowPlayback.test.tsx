import { afterEach, describe, expect, it } from "bun:test";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { PodcastShowPlayback } from "./PodcastShowPlayback";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe("PodcastShowPlayback", () => {
  it("choosing how many to keep saves the show's keep rule", async () => {
    const sent: unknown[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return Response.json({ ok: true }); }) as typeof fetch;
    const view = render(<PodcastShowPlayback sourceId="s1" playback={{ speed: null, skip_intro_s: 0, skip_outro_s: 0, keep_latest: null }} onSaved={async () => {}} />);
    fireEvent.pointerDown(view.getByRole("button", { name: "Playback and saving for this show" }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await view.findByRole("menuitemradio", { name: "Keep the newest 5" }));
    await waitFor(() => expect(sent).toEqual([{ source_id: "s1", auto: { save: "audio", keep_latest: 5 } }]));
  });
});
