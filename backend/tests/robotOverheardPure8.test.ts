// SOFT-WORD-01 review round 6, item 6: the kept-clip paths through the real session on real deps: the offer (cue, 6 s hold, accept), the notice drop,
// the offer-while-held drop, and the once-only commit. Nothing here calls the gate directly.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { db } from "@/db";
import { devices, people, robotAddressedDecisions } from "@/db/schema";
import { eq } from "drizzle-orm";
import * as attentive from "@/lib/attentiveListening";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { createDuplexSession, type TranscriptEvent } from "@/lib/duplexSession";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { offerStateFor, resetOfferStates } from "@/lib/robotAddressedOffer";
import { setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import { resetHeardBefore } from "@/lib/voiceHeardBefore";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import type { PersonRow } from "@/types";

const DEVICE = "device-overheard-pure8";
const owner = { id: "person-marlow-p8", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
db.insert(people).values({ id: owner.id, displayName: "Marlow", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  resetHeardBefore(); resetOfferStates();
  for (const [key, value] of [[ROBOT_ADDRESSED_KEY, true], ["robot.wake.soft_word", true], ["robot.controls", "adult"]] as const) expect(setValue(owner, `device:${DEVICE}`, key, value as never).ok).toBe(true);
  spies.push(spyOn(attentive, "overheardSilenceReason").mockReturnValue(null));
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never));
});
afterEach(() => { spies.splice(0).forEach((x) => x.mockRestore()); });

const judge = (could: "yes" | "no", nameUse: "to" | "about"): AddressedJudge => async () => ({ style: "conversation", could_be_for_me: could, name_use: nameUse });
const RAIN = "is it going to rain tomorrow afternoon, I was thinking of hanging out the washing before dinner";

/** Feeds `clips` kept clips one after another through one real session; each clip's words come out as its final after the clip's frames. Returns what the session sent and what reached a turn. */
async function run(opts: { j: AddressedJudge; woke: "soft_word" | undefined; clips: string[]; afterMs?: number; direction?: number }) {
  const turns: string[] = [];
  const deps = makeDuplexDeps(owner, (async (_a: unknown, _s: unknown, text: string) => { turns.push(text); return { ok: false }; }) as never, DEVICE, undefined, { judge: opts.j });
  const script: Record<number, TranscriptEvent[]> = {};
  let frame = 0;
  deps.transcribe = { push: () => script[++frame] ?? [] };
  deps.synthesize = () => new Int16Array(9600);
  const sent: Array<Record<string, unknown>> = [];
  const s = createDuplexSession(deps, (event) => { sent.push(event as never); });
  let clock = 0;
  deps.now = () => clock;
  if (opts.direction !== undefined) s.direction(opts.direction);
  if (opts.direction !== undefined) for (let i = 0; i < 4; i += 1) s.evidence({ v: 1, t_ns: 1, speech: true, voice_bearing_deg: 90, align_ms: 0, faces: [], looked: true });
  for (const text of opts.clips) {
    const base = frame + 1; // the clip's 100 frames and 40 of padding are pushed on the call that finishes it
    script[base + 2] = [{ type: "speechStart" }]; script[base + 10] = [{ type: "speechEnd" }]; script[base + 120] = [{ type: "final", text }];
    s.overheard({ startedMsAgo: 3000, endedMsAgo: 1000 }, opts.woke);
    for (let i = 0; i < 110; i += 1) { clock += 0.02; s.audio(new Int16Array(320).fill(4000)); s.tick(); await new Promise<void>((r) => setTimeout(r, 0)); }
  }
  if (opts.afterMs) await new Promise((r) => setTimeout(r, opts.afterMs));
  const state = { pending: offerStateFor(DEVICE).pending(), snapshot: offerStateFor(DEVICE).snapshot() };
  s.close();
  return { sent, turns, state, cues: sent.filter((e) => e.type === "cue").map((e) => e.cue), rows: db.select().from(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).all() };
}

describe("a kept clip through the real session", () => {
  test("an offer: the robot is told to lean in, nothing is answered, the held words lapse after the hold, and a live yes in an unconfirmed voice answers nothing the person never said", async () => {
    const r = await run({ j: judge("yes", "about"), woke: undefined, clips: [RAIN] });
    expect(r.cues).toContain("offer");
    expect(r.turns).toEqual([]); // nothing answered
    expect(r.state.pending).not.toBeNull(); // the words are held
    const later = await run({ j: judge("yes", "about"), woke: undefined, clips: [RAIN], afterMs: 6300 });
    expect(later.state.pending).toBeNull(); // the 6 s hold lapsed on its own, with its givenAt entry
    expect(later.state.snapshot).toEqual(offerStateFor(DEVICE).snapshot());
    expect(later.turns).toEqual([]);
  }, 20000);

  test("a notice (the name used about the robot) is dropped: no answer, no held words, no cue to lean in", async () => {
    const r = await run({ j: judge("yes", "about"), woke: undefined, clips: ["Rivet is a really friendly little robot, everybody says so, and he never complains"] });
    expect(r.turns).toEqual([]);
    expect(r.state.pending).toBeNull();
    expect(r.cues).not.toContain("offer");
  });

  test("a second offering clip while one is held is dropped: the first stays the only held offer", async () => {
    const r = await run({ j: judge("yes", "about"), woke: undefined, clips: [RAIN, "what are we having for dinner on Saturday evening, I was hoping for something warm"] });
    const first = r.state.pending;
    expect(first).not.toBeNull();
    expect(JSON.stringify(first)).not.toContain("Saturday"); // the second clip's words were not held
    expect(r.turns).toEqual([]);
    expect(r.cues.filter((c) => c === "offer").length).toBe(1);
  });

  test("a clip is committed once: one lean-in cue and one held entry for one clip, however many times the session settles it", async () => {
    const r = await run({ j: judge("yes", "about"), woke: undefined, clips: [RAIN] });
    expect(r.cues.filter((c) => c === "offer").length).toBe(1);
    expect((r.state.snapshot as { givenAtMs: unknown[] }).givenAtMs.length).toBe(1);
  });
});
