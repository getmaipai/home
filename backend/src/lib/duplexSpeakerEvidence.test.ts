// ONE-WIRE-02: on the two-way socket Home computes who spoke and who is present, and hands both to the turn.
// The bot never asserts them (rules 9 and 12, one-voice-wire-duplex-2026-12-24).
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { setValue } from "@/lib/settings";
import { DEVICE_PEOPLE_GATE_KEY } from "@/settings/peopleGateKeys";
import { homeSpeakerEvidence } from "@/lib/robotSourceEvidence";
import { computeVoiceVerdict } from "@/lib/voiceMatch";
import * as voiceMatch from "@/lib/voiceMatch";
import type { PersonRow } from "@/types";

const DEVICE = "device-one-wire-evidence";
const owner = { id: "person-marlow-ow", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
db.insert(people).values({ id: owner.id, displayName: "Marlow", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const faceAt = (bearing: number) => ({ v: 1, t_ns: 1, speech: true, voice_bearing_deg: 10, align_ms: 20, looked: true, faces: [{ bearing_deg: bearing, width_px: 80, age_ms: 100 }] });
const twoSamples = [faceAt(12), faceAt(8)];
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));

describe("homeSpeakerEvidence", () => {
  test("a matching voice with a face at the voice is a confirmed speaker, alone when no other face shows", () => {
    const out = homeSpeakerEvidence({ voice: "agree", faces: { samples: 2, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: false }, actorId: owner.id, actorRole: "owner" });
    expect(out.speakerEvidence).toEqual({ person: owner.id, basis: "voice_and_face", level: "confirmed" });
    expect(out.present).toEqual([{ person: owner.id, basis: "voice_and_face", level: "confirmed" }]);
  });
  test("a matching voice alone is confirmed but never alone: nobody is shown to be the only one in the room", () => {
    const out = homeSpeakerEvidence({ voice: "agree", faces: undefined, actorId: owner.id, actorRole: "owner" });
    expect(out.speakerEvidence).toEqual({ person: owner.id, basis: "voice", level: "confirmed" });
    expect(out.present).toEqual([]);
  });
  test("a face with no voice match, or a voice that disagrees, names nobody", () => {
    const face = { samples: 2, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: false };
    for (const voice of [null, "disagree"] as const) {
      const out = homeSpeakerEvidence({ voice, faces: face, actorId: owner.id, actorRole: "owner" });
      expect(out.speakerEvidence).toEqual({ person: null, basis: "unknown", level: "unknown" });
      expect(out.present).toEqual([]);
    }
  });
  test("another face in view means the speaker is not alone", () => {
    const out = homeSpeakerEvidence({ voice: "agree", faces: { samples: 2, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: true }, actorId: owner.id, actorRole: "owner" });
    expect(out.speakerEvidence.level).toBe("confirmed");
    expect(out.present).toEqual([]);
  });
});

describe("the two-way turn", () => {
  async function turnOptions(voice: "agree" | "disagree" | null) {
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue(voice as never));
    let seen: Record<string, unknown> | undefined;
    const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen = opts; return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(owner, runTurn, DEVICE);
    await deps.safetyFirstGate!({ text: "Rivet, what is on my calendar", clip: new Float32Array(16000), evidence: twoSamples });
    const stream = deps.reply?.("Rivet, what is on my calendar", []) as AsyncGenerator<string> | undefined;
    await stream?.next().catch(() => undefined);
    return seen;
  }
  test("Home hands the computed speaker evidence and present list to runTurn", async () => {
    const opts = await turnOptions("agree");
    expect(opts?.speakerEvidence).toMatchObject({ person: owner.id, level: "confirmed" });
    expect(opts?.present).toBeDefined();
  });
  test("an unmatched voice reaches runTurn as an unknown speaker", async () => {
    const opts = await turnOptions(null);
    expect(opts?.speakerEvidence).toEqual({ person: null, basis: "unknown", level: "unknown" });
  });

  test("a held run started before Home knew the speaker is not reused for a confirmed voice: the turn runs again with the evidence", async () => {
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue("agree" as never));
    const runs: Array<{ text: string; opts: Record<string, unknown>; released: boolean }> = [];
    const runTurn = ((_a: unknown, _s: string, text: string, opts: Record<string, unknown>) => {
      const entry = { text, opts, released: false };
      runs.push(entry);
      void (opts.speculation as { confirmed: Promise<boolean> } | undefined)?.confirmed.then((ok) => { entry.released = ok; });
      async function* tokens() { yield "Nothing today. "; return { done: true }; }
      return Promise.resolve({ ok: true, kind: "stream", conversationId: "conv-ow", signal: { target: "chat", repair: "none" }, cueSuppressed: false, tokens: tokens(), finalize: () => ({}) }) as never;
    }) as never;
    const deps = makeDuplexDeps(owner, runTurn, DEVICE);
    deps.edge?.("Rivet, what is on my calendar", undefined);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await deps.safetyFirstGate!({ text: "Rivet, what is on my calendar", clip: new Float32Array(16000), evidence: twoSamples });
    for await (const _ of deps.reply("Rivet, what is on my calendar", [])) { /* drain */ }
    expect(runs).toHaveLength(2);
    expect(runs[0]?.released).toBe(false);
    expect(runs[1]?.opts.speculation).toBeUndefined();
    expect(runs[1]?.opts.speakerEvidence).toMatchObject({ person: owner.id, level: "confirmed" });
  });
});

describe("the people gate on the two-way socket (HP1)", () => {
  const gate = (on: boolean) => setValue(owner, `device:${DEVICE}`, DEVICE_PEOPLE_GATE_KEY, on);
  afterEach(() => gate(false));
  const hear = (evidence: unknown[]) => makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE).safetyFirstGate!({ text: "Rivet, what is on my calendar", clip: new Float32Array(16000), evidence });
  test("with the switch on, a line with no live face at the voice is dropped", async () => {
    gate(true);
    expect(await hear([])).toBe("drop");
    expect(await hear([faceAt(120), faceAt(130)])).toBe("drop");
  });
  test("with the switch on, a line with a live face at the voice passes", async () => {
    gate(true);
    expect(await hear(twoSamples)).not.toBe("drop");
  });
  test("with the switch off nothing changes", async () => {
    gate(false);
    expect(await hear([])).not.toBe("drop");
  });
});


describe("R5: only an adult's voice names the speaker, and evidence belongs to one utterance", () => {
  const PRINT = Array.from({ length: 192 }, (_, i) => (i % 7) / 7 + 0.1);
  const face = { samples: 2, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: false };
  test("a teen or a child whose voice matched is still an unknown speaker with nobody present", () => {
    for (const role of ["teen", "child", "guest"]) {
      const out = homeSpeakerEvidence({ voice: "agree", faces: face, actorId: "person-x", actorRole: role });
      expect(out.speakerEvidence).toEqual({ person: null, basis: "unknown", level: "unknown" });
      expect(out.present).toEqual([]);
    }
  });
  test("the real verdict function says agree for a teen with a print, so the role check has to live in the evidence", async () => {
    const teen = { id: "person-teen-ow", role: "teen", displayName: "Quill" } as PersonRow;
    const verdict = await computeVoiceVerdict(
      { person: teen, clip: new Float32Array(16000), sampleRate: 16000 },
      { settingOn: () => true, loadPrints: () => [PRINT], embed: async () => ({ model_id: "nemo-titanet-small-v1", dim: 192, embedding: PRINT }) },
    );
    expect(verdict).toBe("agree");
    expect(homeSpeakerEvidence({ voice: verdict, faces: face, actorId: teen.id, actorRole: teen.role }).speakerEvidence.level).toBe("unknown");
    const adult = await computeVoiceVerdict(
      { person: owner, clip: new Float32Array(16000), sampleRate: 16000 },
      { settingOn: () => true, loadPrints: () => [PRINT], embed: async () => ({ model_id: "nemo-titanet-small-v1", dim: 192, embedding: PRINT }) },
    );
    expect(homeSpeakerEvidence({ voice: adult, faces: face, actorId: owner.id, actorRole: owner.role }).speakerEvidence.level).toBe("confirmed");
  });
  test("a person alone needs a recent look: samples without one never say alone", () => {
    const out = homeSpeakerEvidence({ voice: "agree", faces: { ...face, looked: false }, actorId: owner.id, actorRole: "owner" });
    expect(out.speakerEvidence.level).toBe("confirmed");
    expect(out.present).toEqual([]);
  });
  test("on the real gate path a teen at the robot reaches runTurn as an unknown speaker", async () => {
    const teen = { id: "person-teen-ow", role: "teen", displayName: "Quill" } as PersonRow;
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue("agree" as never));
    let seen: Record<string, unknown> | undefined;
    const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen = opts; return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(teen, runTurn, DEVICE);
    await deps.safetyFirstGate!({ text: "Rivet, what is on my calendar", clip: new Float32Array(16000), evidence: twoSamples });
    for await (const _ of deps.reply("Rivet, what is on my calendar", [])) { /* drain */ }
    expect(seen?.speakerEvidence).toEqual({ person: null, basis: "unknown", level: "unknown" });
    expect(seen?.present).toEqual([]);
  });
  test("a second utterance's gate cannot change the evidence a first reply carries", async () => {
    const verdicts: Array<"agree" | null> = ["agree", null];
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockImplementation((async () => verdicts.shift() ?? null) as never));
    const seen: Array<Record<string, unknown>> = [];
    const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen.push(opts); return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(owner, runTurn, DEVICE);
    await deps.safetyFirstGate!({ text: "Rivet, first line", clip: new Float32Array(16000), evidence: twoSamples });
    await deps.safetyFirstGate!({ text: "Rivet, second line", clip: new Float32Array(16000), evidence: twoSamples });
    for await (const _ of deps.reply("Rivet, first line", [])) { /* drain */ }
    expect(seen[0]?.speakerEvidence).toMatchObject({ person: owner.id, level: "confirmed" });
  });
  test("a line the gate dropped leaves no evidence behind for a reply that skips the gate", async () => {
    setValue(owner, `device:${DEVICE}`, DEVICE_PEOPLE_GATE_KEY, true);
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue("agree" as never));
    const seen: Array<Record<string, unknown>> = [];
    const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen.push(opts); return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(owner, runTurn, DEVICE);
    expect(await deps.safetyFirstGate!({ text: "Rivet, dropped line", clip: new Float32Array(16000), evidence: [] })).toBe("drop");
    setValue(owner, `device:${DEVICE}`, DEVICE_PEOPLE_GATE_KEY, false);
    for await (const _ of deps.reply("Rivet, dropped line", [])) { /* drain */ }
    expect(seen[0]?.speakerEvidence).toBeUndefined();
  });
});
