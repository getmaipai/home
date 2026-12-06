import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor } from "@/lib/music/jobs";
import { musicBody } from "@/lib/music/stack";
import { musicForOutcomes } from "@/lib/composer";
import { resetDb } from "./reset-db";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import type { PersonRow } from "@/types";

let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); fake = installFakeMusicStack(); });
afterEach(() => { fake.restore(); });

async function owner(): Promise<PersonRow> {
  const { TestClient } = await import("./client");
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
async function make(actor: PersonRow) {
  const outcome = await runGenerateMusic({ state: musicState(actor), args: { description: "an original folk song", lyrics: LYRICS, title: "Pancakes", seed: 100 }, callId: "gate", spoken: false });
  return musicForOutcomes([outcome])!.id;
}

describe("song transcript retake gate", () => {
  test("requests transcription only for sung text2music", () => {
    const base = { description: "song", instrumental: false, seconds: 30 } as const;
    expect(musicBody({ ...base, lyrics: "hello" }, "text2music").transcribe).toBe(true);
    expect(musicBody({ ...base, instrumental: true, lyrics: "hello" }, "text2music").transcribe).toBeUndefined();
    expect(musicBody({ ...base, lyrics: "[Instrumental]" }, "text2music").transcribe).toBeUndefined();
    expect(musicBody({ ...base, lyrics: "hello" }, "edit").transcribe).toBeUndefined();
  });

  test("the sung-word check is asked for only when the Stack says it can do it", async () => {
    const actor = await owner();
    __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: false } }));
    await make(actor);
    await waitForMusic(() => fake.submitted.length >= 1);
    expect(fake.submitted[0]!.transcribe).toBeUndefined();
    fake.submitted.length = 0; resetDb();
    const second = await owner();
    __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
    await make(second);
    await waitForMusic(() => fake.submitted.length >= 1);
    expect(fake.submitted[0]!.transcribe).toBe(true);
    __setMusicStatusForTests(undefined);
  });

  test("a song the Stack's check cannot hear is made again once without the check and delivered", async () => {
    const actor = await owner();
    __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
    // The Stack's check fails the first submission only (a getter, so no race with the poll).
    Object.defineProperty(fake, "fail", { configurable: true, get: () => fake.submitted.length < 2 ? { code: "transcript_unavailable", error: "The song could not be checked. Make it again." } : null });
    const id = await make(actor);
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    expect(fake.submitted).toHaveLength(2);
    expect(fake.submitted[0]!.transcribe).toBe(true);
    expect(fake.submitted[1]!.transcribe).toBeUndefined();
    expect((getMusicJobFor(actor, id)?.request as { unchecked?: boolean }).unchecked).toBe(true);
    __setMusicStatusForTests(undefined);
  });

  test("poor transcript retakes once with next seed, then delivers the second result", async () => {
    const actor = await owner(); fake.transcript = (i) => i === 0 ? "morning light" : LYRICS.replace(/\[[^\]]+\]/g, "");
    const id = await make(actor);
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    expect(fake.submitted).toHaveLength(2);
    expect(fake.submitted.map((b) => b.seed)).toEqual([100, 101]);
    expect(getMusicJobFor(actor, id)?.request.retaken).toBe(true);
  });

  test("the first take is kept and delivered when the retake hears worse", async () => {
    const actor = await owner();
    const words = LYRICS.replace(/\[[^\]]+\]/g, "").split(/\s+/).filter(Boolean);
    fake.transcript = (i) => words.slice(0, Math.floor(words.length * (i === 0 ? 0.3 : 0.1))).join(" ");
    const id = await make(actor);
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    expect(fake.submitted.map((b) => b.seed)).toEqual([100, 101]);
    const job = getMusicJobFor(actor, id)!;
    expect(job.seed).toBe(100);
    expect(fake.deleted[0]).toBe("mjob-2");
    expect((job.request as { firstTake?: unknown }).firstTake).toBeUndefined();
  });

  test("the retake is delivered when it hears better, and the first take is deleted", async () => {
    const actor = await owner(); fake.transcript = (i) => i === 0 ? "morning light" : LYRICS.replace(/\[[^\]]+\]/g, "");
    const id = await make(actor);
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    expect(getMusicJobFor(actor, id)!.seed).toBe(101);
    expect(fake.deleted[0]).toBe("mjob-1");
  });

  test("matching transcript and missing transcript do not retake", async () => {
    const actor = await owner(); fake.transcript = () => LYRICS.replace(/\[[^\]]+\]/g, "");
    let id = await make(actor); await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    expect(fake.submitted).toHaveLength(1);
    fake.transcript = undefined;
    id = await make(actor); await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    expect(fake.submitted).toHaveLength(2);
  });

  test("a still poor retake is delivered without another submission", async () => {
    const actor = await owner(); fake.transcript = () => "morning light";
    const id = await make(actor); await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    expect(fake.submitted).toHaveLength(2);
  });

  test("lyrics and transcript are absent from console calls", async () => {
    const actor = await owner(); fake.transcript = () => "private transcript marker";
    const calls: string[] = []; const original = console.log;
    console.log = (...args: unknown[]) => { calls.push(args.map(String).join(" ")); };
    try { const id = await make(actor); await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done"); }
    finally { console.log = original; }
    expect(calls.join(" ")).not.toContain("private transcript marker");
    expect(calls.join(" ")).not.toContain("Morning light");
  });
});

describe("song title tag", () => {
  test("the song title goes to the Stack for a song, and a sound or a blank title sends none", () => {
    const base = { description: "song", instrumental: false, seconds: 30, lyrics: "hello" } as const;
    expect(musicBody({ ...base, title: "  Pancakes  " }, "text2music").title).toBe("Pancakes");
    expect(musicBody({ ...base, title: "x".repeat(300) }, "text2music").title).toHaveLength(200);
    expect(musicBody({ ...base, title: "   " }, "text2music").title).toBeUndefined();
    expect(musicBody(base, "text2music").title).toBeUndefined();
  });
});

describe("reference audio field", () => {
  test("a body never carries reference_audio unless a caller sets it, and the type accepts the Stack's shape", () => {
    const base = { description: "song", instrumental: true, seconds: 30 } as const;
    expect(musicBody(base, "text2music").reference_audio).toBeUndefined();
    const withRef: ReturnType<typeof musicBody> = { ...musicBody(base, "text2music"), reference_audio: { source: "data:audio/mp4;base64,AA==", sha256: "0".repeat(64), role: "style" } };
    expect(withRef.reference_audio?.role).toBe("style");
  });
});
