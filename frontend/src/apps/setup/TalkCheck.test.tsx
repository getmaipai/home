import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { TalkCheck, type TalkPlayer } from "@/apps/setup/TalkCheck";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

type Plan = { turn: () => Response | Promise<Response>; tts: () => Response | Promise<Response> };
function serve(plan: Plan) {
  const calls: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = (typeof input === "string" ? input : input.toString()).split("?")[0]!;
    if (path.endsWith("/api/turn")) { calls.push(`turn:${String(init?.body)}`); return Promise.resolve(plan.turn()); }
    if (path.endsWith("/api/tts")) { calls.push("tts"); return Promise.resolve(plan.tts()); }
    return Promise.resolve(Response.json({}));
  }) as typeof fetch;
  return calls;
}
const answer = () => Response.json({ reply: { text: "Hello! I can answer questions." } });
const audio = () => new Response(new Uint8Array(64), { status: 200 });

function fakePlayer(running: boolean): { make: () => TalkPlayer; player: TalkPlayer & { resumed: number } } {
  const player = {
    resumed: 0, running,
    onFirstAudio: undefined as (() => void) | undefined, onEnded: undefined as (() => void) | undefined,
    addChunk() { this.onFirstAudio?.(); }, finish() { this.onEnded?.(); }, stop() {},
    async resume() { this.resumed += 1; this.running = true; this.onEnded?.(); },
  };
  return { make: () => player, player };
}

describe("TalkCheck", () => {
  test("all ok: asks as a temporary chat, shows the answer, speaks, and says played on this device", async () => {
    const calls = serve({ turn: answer, tts: audio });
    const f = fakePlayer(true);
    const view = render(<TalkCheck makePlayer={f.make} onSkip={() => {}} />);
    await waitFor(() => expect(view.container.textContent).toContain("Played on this device"));
    expect(view.container.textContent).toContain("Hello! I can answer questions.");
    for (const word of ["Asked", "Answered", "Spoke"]) expect(view.container.textContent).toContain(word);
    expect(calls[0]).toContain("\"temporary\":true");
    expect(calls).toContain("tts");
  });

  test("the answer fails, then Try again recovers and speaks", async () => {
    let fail = true;
    serve({ turn: () => fail ? new Response(JSON.stringify({ error: "down" }), { status: 503 }) : answer(), tts: audio });
    const f = fakePlayer(true);
    const view = render(<TalkCheck makePlayer={f.make} onSkip={() => {}} />);
    const retry = await view.findByText("Try again");
    expect(view.container.textContent).toContain("Home could not get an answer");
    fail = false;
    fireEvent.click(retry);
    await waitFor(() => expect(view.container.textContent).toContain("Played on this device"));
  });

  test("speech fails with plain words and a Try again, and the answer stays on screen", async () => {
    let fail = true;
    serve({ turn: answer, tts: () => fail ? new Response("no", { status: 500 }) : audio() });
    const f = fakePlayer(true);
    const view = render(<TalkCheck makePlayer={f.make} onSkip={() => {}} />);
    const retry = await view.findByText("Try again");
    expect(view.container.textContent).toContain("Hello! I can answer questions.");
    expect(view.container.textContent).toContain("could not speak");
    fail = false;
    fireEvent.click(retry);
    await waitFor(() => expect(view.container.textContent).toContain("Played on this device"));
  });

  test("blocked audio shows Tap to hear it and plays after the tap", async () => {
    serve({ turn: answer, tts: audio });
    const f = fakePlayer(false);
    const view = render(<TalkCheck makePlayer={f.make} onSkip={() => {}} />);
    const tap = await view.findByText("Tap to hear it");
    expect(view.container.textContent).not.toContain("Played on this device");
    fireEvent.click(tap);
    await waitFor(() => expect(view.container.textContent).toContain("Played on this device"));
    expect(f.player.resumed).toBe(1);
  });

  test("Skip this check leaves at any time", async () => {
    serve({ turn: () => new Promise<Response>(() => {}), tts: audio });
    let skipped = 0;
    const view = render(<TalkCheck makePlayer={fakePlayer(true).make} onSkip={() => { skipped += 1; }} />);
    fireEvent.click(await view.findByText("Skip this check"));
    expect(skipped).toBe(1);
  });

  test("an empty {} reply from every route is a plain problem, not a crash", async () => {
    serve({ turn: () => Response.json({}), tts: () => Response.json({}) });
    const view = render(<TalkCheck makePlayer={fakePlayer(true).make} onSkip={() => {}} />);
    await view.findByText("Try again");
    expect(view.container.textContent).toContain("Home could not get an answer");
    expect(view.container.textContent).toContain("Skip this check");
  });
});
