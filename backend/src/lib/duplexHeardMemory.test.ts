// The memory rule for heard speech on the two-way socket (docs/design/bot-heard-memory-2027-01-01.md): Home works out one verdict per
// line from its own evidence, hands it to the turn, and the steps that save something the line said follow it.
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import * as fastLoop from "@/lib/learning/fastLoop";
import * as heardFact from "@/lib/perception/heardFact";
import { __resetMediaDialogueForTests, holdMediaTitle } from "@/lib/perception/mediaDialogue";
import { sourceLabelerFor } from "@/lib/robotSourceLabel";
import { __resetTurnTraceForTests, beginTurnTrace, formatTimeline, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import * as voiceMatch from "@/lib/voiceMatch";
import type { PersonRow } from "@/types";

const DEVICE = "device-heard-memory";
const owner = { id: "person-sage-hm", role: "owner", displayName: "Sage" } as PersonRow;
const now = new Date().toISOString();
db.insert(people).values({ id: owner.id, displayName: "Sage", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const faceAt = (bearing: number) => ({ v: 1, t_ns: 1, speech: true, voice_bearing_deg: 10, align_ms: 20, looked: true, faces: [{ bearing_deg: bearing, width_px: 80, age_ms: 100 }] });
const faceAtVoice = [faceAt(12), faceAt(8)];
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); __resetMediaDialogueForTests(); });

/** One heard line through the real gate and the real reply, with a turn that only records what it was handed. */
async function hear(text: string, given: { voice?: "agree" | null; evidence?: unknown[]; directionRad?: number; traceId?: string | null } = {}) {
  spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue((given.voice ?? null) as never));
  const heardLines = spyOn(fastLoop, "hearLine");
  const heardFacts = spyOn(heardFact, "noteHeardFact");
  spies.push(heardLines, heardFacts);
  let seen: Record<string, unknown> | undefined;
  const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen = opts; return Promise.resolve({ ok: false }); }) as never;
  const deps = makeDuplexDeps(owner, runTurn, DEVICE);
  const gate = await deps.safetyFirstGate!({ text, clip: new Float32Array(16000), ...(given.evidence ? { evidence: given.evidence } : {}), ...(given.directionRad === undefined ? {} : { directionRad: given.directionRad }), ...(given.traceId ? { traceId: given.traceId } : {}) });
  // Only a line the gate lets through is answered, as on the socket.
  const answered = gate === "allow" || (typeof gate === "object" && gate.action === "allow");
  if (answered) {
    const stream = deps.reply?.(text, []) as AsyncGenerator<string> | undefined;
    await stream?.next().catch(() => undefined);
  }
  return { gate, answered, memory: seen?.heardMemory, live: heardLines.mock.calls.map((call) => (call[0] as { live: boolean }).live) };
}

describe("the memory verdict on the two-way socket", () => {
  test("a live face at the voice: the turn may save, and what the line teaches is learned", async () => {
    const out = await hear("Rivet, I love pineapple pizza more than anything", { evidence: faceAtVoice });
    expect(out.memory).toEqual({ allow: true, reason: "face_at_voice" });
    expect(out.live).toEqual([true]);
  });

  test("words alone, with nobody seen: nothing the line says is learned, answered or not", async () => {
    const out = await hear("I love pineapple pizza more than anything");
    if (out.answered) expect(out.memory).toEqual({ allow: false, reason: "no_evidence" });
    expect(out.live).toEqual([false]);
  });

  test("a known voice with no name and no face saves nothing", async () => {
    const out = await hear("I love pineapple pizza more than anything", { voice: "agree" });
    if (out.answered) expect(out.memory).toEqual({ allow: false, reason: "no_evidence" });
    expect(out.live).toEqual([false]);
  });

  test("the bot's name alone saves nothing", async () => {
    expect((await hear("Rivet, I love this movie")).memory).toEqual({ allow: false, reason: "name_alone" });
  });

  test("the bot's name with a known voice may save", async () => {
    expect((await hear("Rivet, I love this movie", { voice: "agree" })).memory).toEqual({ allow: true, reason: "name_and_voice" });
  });

  test("the bot's name while Home has identified what is playing may save", async () => {
    holdMediaTitle(DEVICE, "The Long Harbor", "title");
    expect((await hear("Rivet, I love this movie")).memory).toEqual({ allow: true, reason: "name_and_content" });
  });

  test("a line from where the room map has a screen saves nothing, even with the name, a known voice and an identified title", async () => {
    sourceLabelerFor(DEVICE).sawScreen("tv", 0);
    holdMediaTitle(DEVICE, "The Long Harbor", "title");
    const out = await hear("Rivet, I love this movie", { voice: "agree", directionRad: Math.PI / 2 });
    // The gate may drop the line outright (then there is no turn at all); a line that is answered carries the refusal.
    if (out.memory !== undefined) expect(out.memory).toEqual({ allow: false, reason: "source_screen" });
    else expect(out.gate).not.toBe("allow");
    expect(out.live.every((live) => live === false)).toBe(true);
  });
});

describe("the turn record", () => {
  afterEach(() => { setHouseholdSettingValue(TURN_TRACE_KEY, false); __resetTurnTraceForTests(); });

  test("a refused save is written to the robot turn record with its reason, and a save that is allowed says why", async () => {
    setHouseholdSettingValue(TURN_TRACE_KEY, true);
    __resetTurnTraceForTests();
    const refused = beginTurnTrace();
    await hear("Rivet, I love this movie", { traceId: refused });
    const allowed = beginTurnTrace();
    await hear("Rivet, I love pineapple pizza more than anything", { evidence: faceAtVoice, traceId: allowed });
    const reasons = (id: string | null) => turnTraces().find((row) => row.id === id)?.stages.map((stage) => stage.reason) ?? [];
    expect(reasons(refused)).toContain("mem:refused:name_alone");
    expect(reasons(allowed)).toContain("mem:allowed:face_at_voice");
    expect(formatTimeline(turnTraces())).toContain("reason: mem:refused:name alone");
  });
});
