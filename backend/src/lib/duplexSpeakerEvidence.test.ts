// ONE-WIRE-02: on the two-way socket Home computes who spoke and who is present, and hands both to the turn.
// The bot never asserts them (rules 9 and 12, one-voice-wire-duplex-2026-12-24).
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { db } from "@/db";
import { __resetFloorsForTests } from "@/lib/robotFloor";
import { devices, people } from "@/db/schema";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { setValue } from "@/lib/settings";
import { DEVICE_PEOPLE_GATE_KEY } from "@/settings/peopleGateKeys";
import { homeSpeakerEvidence, lookedRecently } from "@/lib/robotSourceEvidence";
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
// A line that calls the robot opens its floor (lib/robotFloor.ts); each test starts outside it.
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); __resetFloorsForTests(); });

describe("homeSpeakerEvidence", () => {
  test("a matching voice with a face at the voice is a confirmed speaker, alone when no other face shows", () => {
    const out = homeSpeakerEvidence({ voice: "agree", lookedRecently: true, faces: { samples: 2, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: false }, actorId: owner.id, actorRole: "owner" });
    expect(out.speakerEvidence).toEqual({ person: owner.id, basis: "voice_and_face", level: "confirmed" });
    expect(out.present).toEqual([{ person: owner.id, basis: "voice_and_face", level: "confirmed" }]);
  });
  test("a matching voice alone is confirmed but never alone: nobody is shown to be the only one in the room", () => {
    const out = homeSpeakerEvidence({ voice: "agree", lookedRecently: true, faces: undefined, actorId: owner.id, actorRole: "owner" });
    expect(out.speakerEvidence).toEqual({ person: owner.id, basis: "voice", level: "confirmed" });
    expect(out.present).toEqual([]);
  });
  test("a face with no voice match, or a voice that disagrees, names nobody", () => {
    const face = { samples: 2, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: false };
    for (const voice of [null, "disagree"] as const) {
      const out = homeSpeakerEvidence({ voice, lookedRecently: true, faces: face, actorId: owner.id, actorRole: "owner" });
      expect(out.speakerEvidence).toEqual({ person: null, basis: "unknown", level: "unknown" });
      expect(out.present).toEqual([]);
    }
  });
  test("another face in view means the speaker is not alone", () => {
    const out = homeSpeakerEvidence({ voice: "agree", lookedRecently: true, faces: { samples: 2, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: true }, actorId: owner.id, actorRole: "owner" });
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
      const out = homeSpeakerEvidence({ voice: "agree", lookedRecently: true, faces: face, actorId: "person-x", actorRole: role });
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
    expect(homeSpeakerEvidence({ voice: verdict, lookedRecently: true, faces: face, actorId: teen.id, actorRole: teen.role }).speakerEvidence.level).toBe("unknown");
    const adult = await computeVoiceVerdict(
      { person: owner, clip: new Float32Array(16000), sampleRate: 16000 },
      { settingOn: () => true, loadPrints: () => [PRINT], embed: async () => ({ model_id: "nemo-titanet-small-v1", dim: 192, embedding: PRINT }) },
    );
    expect(homeSpeakerEvidence({ voice: adult, lookedRecently: true, faces: face, actorId: owner.id, actorRole: owner.role }).speakerEvidence.level).toBe("confirmed");
  });
  test("a person alone needs a recent look: samples without one never say alone", () => {
    const out = homeSpeakerEvidence({ voice: "agree", lookedRecently: false, faces: face, actorId: owner.id, actorRole: "owner" });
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


// ---- Review round 2: no shared variable, a real freshness check, entries expire, the real verdict for every role ----
import { biometricPrints } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { encryptSecret } from "@/lib/secrets";
import * as stack from "@/lib/stackEngine";

const PRINT192 = Array.from({ length: 192 }, (_, i) => (i === 0 ? 1 : 0));
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
const freshAge = [0.1, 0.2];

describe("two gates in flight at once", () => {
  async function race(order: "adult-first" | "other-first") {
    const a = deferred<"agree" | null>();
    const b = deferred<"agree" | null>();
    const verdicts = [a, b];
    let call = 0;
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockImplementation((() => verdicts[call++]!.promise) as never));
    const seen: Record<string, Record<string, unknown>> = {};
    const runTurn = ((_a: unknown, _s: unknown, text: string, opts: Record<string, unknown>) => { seen[text] = opts; return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(owner, runTurn, DEVICE);
    const gateA = deps.safetyFirstGate!({ text: "Rivet, adult line", clip: new Float32Array(16000), evidence: twoSamples, evidenceAgeS: freshAge } as never);
    const gateB = deps.safetyFirstGate!({ text: "Rivet, other line", clip: new Float32Array(16000), evidence: twoSamples, evidenceAgeS: freshAge } as never);
    const first = order === "adult-first" ? a : b;
    const second = order === "adult-first" ? b : a;
    first.resolve(first === a ? "agree" : null);
    second.resolve(second === a ? "agree" : null);
    await Promise.all([gateA, gateB]);
    for (const text of ["Rivet, adult line", "Rivet, other line"]) for await (const _ of deps.reply(text, [])) { /* drain */ }
    return seen;
  }
  for (const order of ["adult-first", "other-first"] as const) {
    test(`each reply carries its own utterance's evidence (${order})`, async () => {
      const seen = await race(order);
      expect(seen["Rivet, adult line"]?.speakerEvidence).toMatchObject({ person: owner.id, level: "confirmed" });
      expect(seen["Rivet, other line"]?.speakerEvidence).toEqual({ person: null, basis: "unknown", level: "unknown" });
      expect(seen["Rivet, other line"]?.present).toEqual([]);
    });
  }
  test("two overlapping lines with the same words fail closed: neither carries the other's evidence", async () => {
    const verdicts = ["agree", null] as const;
    let call = 0;
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockImplementation((async () => verdicts[call++]) as never));
    const seen: Array<Record<string, unknown>> = [];
    const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen.push(opts); return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(owner, runTurn, DEVICE);
    const input = { text: "Rivet, same words", clip: new Float32Array(16000), evidence: twoSamples, evidenceAgeS: freshAge } as never;
    await Promise.all([deps.safetyFirstGate!(input), deps.safetyFirstGate!(input)]);
    for await (const _ of deps.reply("Rivet, same words", [])) { /* drain */ }
    expect(seen[0]?.speakerEvidence).toEqual({ person: null, basis: "unknown", level: "unknown" });
  });
});

describe("a recent look is a clock check on Home's own receive time", () => {
  const run = async (evidenceAgeS: number[] | undefined) => {
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue("agree" as never));
    let seen: Record<string, unknown> | undefined;
    const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen = opts; return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(owner, runTurn, DEVICE);
    await deps.safetyFirstGate!({ text: "Rivet, look line", clip: new Float32Array(16000), evidence: twoSamples, ...(evidenceAgeS ? { evidenceAgeS } : {}) } as never);
    for await (const _ of deps.reply("Rivet, look line", [])) { /* drain */ }
    return seen;
  };
  test("samples received a moment ago may say alone", async () => {
    expect((await run([0.1, 0.2]))?.present).toHaveLength(1);
  });
  test("samples that are old, or whose age Home does not know, never say alone", async () => {
    expect((await run([30, 31]))?.present).toEqual([]);
    expect((await run(undefined))?.present).toEqual([]);
  });
});

describe("an entry for a line that never gets a reply expires", () => {
  test("after the hold time the reply carries no evidence", async () => {
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue("agree" as never));
    let seen: Record<string, unknown> | undefined;
    const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen = opts; return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(owner, runTurn, DEVICE);
    await deps.safetyFirstGate!({ text: "Rivet, late line", clip: new Float32Array(16000), evidence: twoSamples, evidenceAgeS: freshAge } as never);
    const real = Date.now();
    spies.push(spyOn(Date, "now").mockReturnValue(real + 120_000));
    for await (const _ of deps.reply("Rivet, late line", [])) { /* drain */ }
    expect(seen?.speakerEvidence).toBeUndefined();
  });
});

describe("the real voice check for every role, through the real gate and reply", () => {
  const at = new Date().toISOString();
  function enrol(id: string, role: string) {
    db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "test", createdAt: at, updatedAt: at, hlc: nextHlc() } as never).onConflictDoNothing().run();
    db.insert(biometricPrints).values({ id: `print-${id}`, personId: id, modality: "voice", modelId: "nemo-titanet-small-v1", modelSha256: "a".repeat(64), dim: 192, embeddingEncrypted: encryptSecret(JSON.stringify(PRINT192)), capturedBy: null, consentAt: at, consentedByPersonId: id, createdAt: at, updatedAt: at, deletedAt: null, hlc: nextHlc() } as never).onConflictDoNothing().run();
    const self = { id, role, displayName: id } as PersonRow;
    setValue(self, `person:${id}`, "person.voice.match", true);
    return self;
  }
  async function reaches(actor: PersonRow) {
    spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { model_id: "nemo-titanet-small-v1", dim: 192, embedding: PRINT192 } }) } as never));
    let seen: Record<string, unknown> | undefined;
    const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen = opts; return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(actor, runTurn, DEVICE);
    await deps.safetyFirstGate!({ text: "Rivet, real line", clip: new Float32Array(16000), evidence: twoSamples, evidenceAgeS: freshAge } as never);
    for await (const _ of deps.reply("Rivet, real line", [])) { /* drain */ }
    return seen;
  }
  for (const role of ["teen", "child", "guest"]) {
    test(`a ${role} never gets confirmed evidence`, async () => {
      const seen = await reaches(enrol(`person-real-${role}`, role));
      expect(seen?.speakerEvidence).toEqual({ person: null, basis: "unknown", level: "unknown" });
      expect(seen?.present).toEqual([]);
    });
  }
  test("an adult with the same print is confirmed (control)", async () => {
    const seen = await reaches(enrol("person-real-adult", "adult"));
    expect(seen?.speakerEvidence).toMatchObject({ person: "person-real-adult", level: "confirmed" });
  });
});


describe("round 3: a throwing gate, a clock that steps back, and the 2 s edge", () => {
  test("a gate that throws leaves no evidence behind, even when another line with the same words was allowed before", async () => {
    const verdicts: Array<"agree" | "throw"> = ["agree", "throw"];
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockImplementation((async () => { const v = verdicts.shift(); if (v === "throw") throw new Error("verdict service down"); return v; }) as never));
    let seen: Record<string, unknown> | undefined;
    const runTurn = ((_a: unknown, _s: unknown, _t: string, opts: Record<string, unknown>) => { seen = opts; return Promise.resolve({ ok: false }); }) as never;
    const deps = makeDuplexDeps(owner, runTurn, DEVICE);
    const input = { text: "Rivet, same words again", clip: new Float32Array(16000), evidence: twoSamples, evidenceAgeS: freshAge } as never;
    await deps.safetyFirstGate!(input); // A: allowed and stored, its reply never runs
    await deps.safetyFirstGate!(input).catch(() => undefined); // B: the gate throws
    for await (const _ of deps.reply("Rivet, same words again", [])) { /* drain */ }
    expect(seen?.speakerEvidence).toBeUndefined();
  });
  test("a clock that steps backwards never makes an old look fresh", () => {
    const sample = faceAt(10);
    expect(lookedRecently([sample], [-5])).toBe(false);
    expect(lookedRecently([sample], [Number.NaN])).toBe(false);
  });
  test("the recent-look edge is 2 s: 2.0 counts, just past it does not", () => {
    const sample = faceAt(10);
    expect(lookedRecently([sample], [2])).toBe(true);
    expect(lookedRecently([sample], [2.001])).toBe(false);
  });
});
