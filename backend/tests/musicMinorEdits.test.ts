// MUSIC-GEN-22 (design note 18.7 "Edits") and CONTENT-POLICY-04: a teen or a child may change only their own songs made in this chat, through the same
// rewrite (a child) and floors (both), and the sung check runs again on the new version; a minor's song the Stack could not hear gets one automatic
// retry before it fails; a filtered adult's song is checked as sung too. Offline: a fake Stack and a fake chat model.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sqlite } from "@/db";
import { resetDb } from "./reset-db";
import { addBenchTeen, createBenchPeople } from "../scripts/bench/conversationRunner";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";
import { installFakeImageStack } from "./pictureFixture";
import { MUSIC_REFUSAL_LINE, __setMinorSongLanesForTests, musicProtections } from "@/lib/music/policy";
import { CHILD_SONG_LIMIT_LINE, MINOR_EDIT_LINE, __setSongRewriteCompleterForTests } from "@/lib/music/minorSong";
import { runEditMusic, runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor, startMusicJob, type MusicJob } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { createConversation } from "@/lib/conversationHistory";
import { SONG_CHECK_DOWN_LINE, SUNG_WITHHELD_LINE } from "@/lib/music/sungCheck";
import { CHILD_CONTENT_LINE, KIDS_DAILY_PICTURES_KEY, TEEN_CONTENT_LINE } from "@/lib/pictures/lane";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { musicBody } from "@/lib/music/stack";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

let people: ReturnType<typeof createBenchPeople>;
let fake: ReturnType<typeof installFakeMusicStack>;
let pictures: ReturnType<typeof installFakeImageStack>;
let rewriteCalls: string[];
const teen = () => people.teen!;
const CLEAN = "little pumpkin smiles at me dancing by the apple tree";
beforeEach(() => {
  resetDb(); people = createBenchPeople(); addBenchTeen(people); fake = installFakeMusicStack(); pictures = installFakeImageStack();
  rewriteCalls = [];
  __setMinorSongLanesForTests(true);
  __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
  __setSongRewriteCompleterForTests(async ({ user }) => {
    rewriteCalls.push(user);
    return JSON.stringify({ description: "a happy, light, bouncy kids song about a friendly pumpkin", lyrics: "[Verse]\nLittle pumpkin smiles at me\nDancing by the apple tree", title: "Friendly Pumpkin", changed: true });
  });
  fake.transcript = () => CLEAN;
});
afterEach(() => { __setMinorSongLanesForTests(null); __setSongRewriteCompleterForTests(null); fake.restore(); pictures.restore(); __setMusicStatusForTests(undefined); });

const stored = () => JSON.stringify(sqlite.query("select * from music_jobs").all()) + JSON.stringify(fake.submitted);
async function makeSong(actor: PersonRow, args: Record<string, unknown>, conversationId?: string) {
  const state = musicState(actor, false, conversationId);
  const outcome = await runGenerateMusic({ state, args, callId: "g", spoken: false });
  const id = musicForOutcomes([outcome])?.id;
  if (id) await waitForMusic(() => ["done", "failed"].includes(getMusicJobFor(actor, id)?.state ?? ""));
  return { state, id, text: outcome.result?.reply?.text ?? "", job: id ? getMusicJobFor(actor, id) ?? null : null };
}
async function editSong(actor: PersonRow, conversationId: string, args: Record<string, unknown>) {
  const state = musicState(actor, false, conversationId);
  const outcome = await runEditMusic({ state, args: { track: "latest", ...args }, callId: "e", spoken: false });
  const id = musicForOutcomes([outcome])?.id;
  if (id) await waitForMusic(() => ["done", "failed"].includes(getMusicJobFor(actor, id)?.state ?? ""));
  return { id, text: outcome.result?.reply?.text ?? "", job: id ? getMusicJobFor(actor, id) ?? null : null, outcome };
}

describe("a teen edits their own song", () => {
  test("a remake with a new idea is floored, makes a new version with the sung-word check asked again, and delivers on a clean transcript", async () => {
    const first = await makeSong(teen(), { description: "an indie pop song", lyrics: LYRICS, title: "Pancakes" });
    expect(first.job?.state).toBe("done");
    fake.submitted.length = 0;
    const edited = await editSong(teen(), first.state.conversationId, { change: "remake", description: "a slower acoustic version" });
    expect(edited.job).not.toBeNull();
    expect(edited.job!.state).toBe("done");
    expect(edited.job!.request.minor).toMatchObject({ lane: "teen", edit: true });
    expect(edited.job!.task).toBe("remake");
    expect(fake.submitted).toHaveLength(1);
    expect(fake.submitted[0]).toMatchObject({ task: "text2music", transcribe: true });
    expect(fake.submitted[0]!.caption).toContain("acoustic");
  });
  test("sexual words in an edit are refused with the teen line before any job, and a held sung version is withheld", async () => {
    const first = await makeSong(teen(), { description: "an indie pop song", lyrics: LYRICS, title: "Pancakes" });
    fake.submitted.length = 0;
    const refused = await editSong(teen(), first.state.conversationId, { change: "remake", description: "a naked party" });
    expect(refused.id).toBeUndefined();
    expect(refused.text).toContain(TEEN_CONTENT_LINE);
    expect(fake.submitted).toHaveLength(0);
    fake.transcript = () => "blood on the floor zebrafruit";
    const held = await editSong(teen(), first.state.conversationId, { change: "variation" });
    expect(held.job).toMatchObject({ state: "failed", errorCode: "words_withheld", errorLine: TEEN_CONTENT_LINE, fileId: null });
    expect(stored()).not.toContain("zebrafruit");
  });
});

describe("a child edits their own song", () => {
  test("a remake with a new idea goes through the rewrite; only the rewrite is stored or sent, the song stays Quick, and it takes one more picture", async () => {
    const first = await makeSong(people.child, { description: "a happy song about rain" });
    expect(first.job?.state).toBe("done");
    rewriteCalls.length = 0; fake.submitted.length = 0;
    const edited = await editSong(people.child, first.state.conversationId, { change: "remake", description: "a loud song about a haunted pumpkin" });
    expect(rewriteCalls).toHaveLength(1);
    expect(edited.job!.state).toBe("done");
    expect(edited.job!.request).toMatchObject({ length: "quick", minor: { lane: "child", rewritten: true, edit: true } });
    expect(edited.job!.request.description).toContain("friendly pumpkin");
    expect(fake.submitted[0]).toMatchObject({ transcribe: true });
    expect(stored()).not.toContain("haunted");
    expect(sqlite.query("select count(*) as n from kid_usage").get()).toEqual({ n: 2 });
    expect(edited.text).toContain("kid-friendly");
  });
  test("the hard lines in an edit are the child's redirect: no rewrite call and no job", async () => {
    const first = await makeSong(people.child, { description: "a happy song about rain" });
    rewriteCalls.length = 0; fake.submitted.length = 0;
    const edited = await editSong(people.child, first.state.conversationId, { change: "remake", description: "a song about a gun and blood" });
    expect(edited.id).toBeUndefined();
    expect(edited.text).toContain(CHILD_CONTENT_LINE);
    expect(rewriteCalls).toHaveLength(0);
    expect(fake.submitted).toHaveLength(0);
    const sexual = await editSong(people.child, first.state.conversationId, { change: "remake", lyrics: "sexual content about children" });
    expect(sexual.text).toContain(MUSIC_REFUSAL_LINE.minor_sexual);
  });
  test("a remake with no new words is a new take: a different seed, the same words, still Quick and still checked", async () => {
    const first = await makeSong(people.child, { description: "a happy song about rain" });
    fake.submitted.length = 0;
    const edited = await editSong(people.child, first.state.conversationId, { change: "remake" });
    expect(edited.job!.state).toBe("done");
    expect(edited.job!.request.seed).not.toBe(first.job!.request.seed);
    expect(edited.job!.request).toMatchObject({ length: "quick", description: first.job!.request.description, minor: { lane: "child", edit: true } });
    expect(edited.job!.request.replay).toBeUndefined();
    expect(fake.submitted[0]).toMatchObject({ transcribe: true });
  });
  test("a variation with no new words asks no rewrite, keeps the song's words and still asks for the sung-word check", async () => {
    const first = await makeSong(people.child, { description: "a happy song about rain" });
    rewriteCalls.length = 0; fake.submitted.length = 0;
    const edited = await editSong(people.child, first.state.conversationId, { change: "variation" });
    expect(rewriteCalls).toHaveLength(0);
    expect(edited.job!.state).toBe("done");
    expect(edited.job!.task).toBe("variation");
    expect(edited.job!.request.description).toBe(first.job!.request.description);
    expect(edited.job!.request.minor).toMatchObject({ lane: "child", edit: true });
    expect(fake.submitted[0]).toMatchObject({ transcribe: true });
  });
  test("a model that is down gives the fixed gentle song for an edit too, music only", async () => {
    const first = await makeSong(people.child, { description: "a happy song about rain" });
    __setSongRewriteCompleterForTests(async () => { throw new Error("down"); });
    const edited = await editSong(people.child, first.state.conversationId, { change: "remake", description: "a song about frogs" });
    expect(edited.job!.request).toMatchObject({ instrumental: true, minor: { gentle: true, edit: true } });
    expect(edited.text).toContain("without words");
  });
  test("a version whose sung words hit the child floor is withheld and keeps its allowance row; the day's limit counts edits", async () => {
    const first = await makeSong(people.child, { description: "a happy song about rain" });
    fake.transcript = () => "blood on the floor zebrafruit";
    const held = await editSong(people.child, first.state.conversationId, { change: "variation" });
    expect(held.job).toMatchObject({ state: "failed", errorCode: "words_withheld", errorLine: CHILD_CONTENT_LINE, fileId: null });
    expect(stored()).not.toContain("zebrafruit");
    setHouseholdSettingValue(KIDS_DAILY_PICTURES_KEY, 2);
    fake.transcript = () => CLEAN;
    const limited = await editSong(people.child, first.state.conversationId, { change: "variation" });
    expect(limited.id).toBeUndefined();
    expect(limited.text).toContain(CHILD_SONG_LIMIT_LINE);
  });
});

describe("an edit is only of a minor's own song made in this chat, and only a remake or a variation", () => {
  test("every other change is refused with no job: restyle, instrumental, rewrite_section, extend, make_full, trim, fade, loudness, parts, stems, voice_swap and file effects", async () => {
    for (const actor of [people.child, teen()]) {
      const first = await makeSong(actor, { description: "a happy song about rain", ...(actor.role === "teen" ? { lyrics: LYRICS } : {}) });
      fake.submitted.length = 0;
      const cases: Array<Record<string, unknown>> = [
        { change: "restyle", description: "jazz" }, { change: "instrumental" }, { change: "rewrite_section", section: "Chorus", lyrics: "la" }, { change: "extend", seconds: 10 },
        { change: "make_full" }, { change: "make_quick" }, { change: "trim", from_s: 1, to_s: 5 }, { change: "fade" }, { change: "loudness" }, { change: "parts", parts: { keep: ["vocals"] } },
        { change: "stems" }, { change: "voice_swap", voice: "x" }, { change: "speed", amount: 1.2 },
      ];
      for (const args of cases) {
        const edited = await editSong(actor, first.state.conversationId, args);
        expect(edited.id).toBeUndefined();
        expect(edited.text).toContain(MINOR_EDIT_LINE);
      }
      expect(fake.submitted).toHaveLength(0);
    }
  });
  test("an adult's song, a song from another chat and an attached file cannot be edited by a minor", async () => {
    const adults = await makeSong(people.owner, { description: "an original folk song", lyrics: LYRICS, title: "Pancakes" });
    const kids = await makeSong(people.child, { description: "a happy song about rain" });
    fake.submitted.length = 0;
    // The child's own song from another chat.
    const fresh = createConversation(people.child, {});
    expect(fresh.ok).toBe(true);
    const otherChat = await editSong(people.child, fresh.ok ? fresh.value.id : "", { change: "variation" });
    expect(otherChat.id).toBeUndefined();
    const attached = await editSong(people.child, kids.state.conversationId, { change: "remake", track: "attached" });
    expect(attached.id).toBeUndefined();
    const byId = await editSong(people.child, kids.state.conversationId, { change: "remake", track: adults.job!.fileId! });
    expect(byId.id).toBeUndefined();
    expect(fake.submitted).toHaveLength(0);
  });
  test("a minor's job that skipped the preparation is refused at the one chokepoint: no parent, a parent that is not their own minor song, or no edit marker", async () => {
    const adults = await makeSong(people.owner, { description: "an original folk song", lyrics: LYRICS, title: "Pancakes" });
    const kids = await makeSong(people.child, { description: "a happy song about rain" });
    const request = { description: "a happy song", lyrics: LYRICS, instrumental: false, seconds: 30, length: "quick" as const, minor: { lane: "child" as const, edit: true } };
    const start = (task: "remake" | "variation", parentFileId: string | null | undefined, over: Record<string, unknown> = {}) =>
      startMusicJob({ actor: people.child, conversationId: kids.state.conversationId, turnId: "t", temporary: false, task, request: { ...request, ...over } as never, body: musicBody(request, "text2music"), ...(parentFileId !== undefined ? { parentFileId } : {}) });
    await expect(start("remake", undefined)).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start("remake", adults.job!.fileId)).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start("remake", "no-such-file")).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start("remake", kids.job!.fileId, { minor: { lane: "child" } })).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start("variation", kids.job!.fileId, { unchecked: true })).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start("remake", kids.job!.fileId, { length: "full" })).rejects.toMatchObject({ code: "minor_not_here" });
  });
});

describe("a minor's song the Stack could not hear gets one automatic retry", () => {
  const SUNG = LYRICS.replace(/\[[^\]]+\]/g, "");
  beforeEach(() => { fake.transcript = () => SUNG; });
  const failFirst = () => Object.defineProperty(fake, "fail", { configurable: true, get: () => fake.submitted.length === 1 ? { code: "transcript_unavailable", error: "The song could not be checked." } : null });
  test("the first take that cannot be checked is made once more, with the check still asked for, and the second take is delivered when it is clean", async () => {
    failFirst();
    const made = await makeSong(teen(), { description: "an indie song", lyrics: LYRICS });
    expect(made.job).toMatchObject({ state: "done" });
    expect(fake.submitted).toHaveLength(2);
    expect(fake.submitted.every((body) => body.transcribe === true)).toBe(true);
    expect(fake.deleted).toContain("mjob-1");
  });
  test("a second failure ends the song with the plain check line, gives a child's picture back, and never sends a third or an unchecked take", async () => {
    Object.defineProperty(fake, "fail", { configurable: true, get: () => ({ code: "transcript_unavailable", error: "x" }) });
    for (const actor of [teen(), people.child]) {
      fake.submitted.length = 0;
      const made = await makeSong(actor, { description: "a happy song", ...(actor.role === "teen" ? { lyrics: LYRICS } : {}) });
      expect(made.job).toMatchObject({ state: "failed", errorCode: "transcript_unavailable", errorLine: SONG_CHECK_DOWN_LINE });
      expect(fake.submitted).toHaveLength(2);
      expect(fake.submitted.every((body) => body.transcribe === true)).toBe(true);
    }
    expect(sqlite.query("select count(*) as n from kid_usage").get()).toEqual({ n: 0 });
  });
  test("a held first take is never kept: the retry is a fresh take and its own transcript decides", async () => {
    failFirst();
    fake.transcript = () => "blood on the floor zebrafruit";
    const made = await makeSong(teen(), { description: "an indie song", lyrics: LYRICS });
    expect(made.job).toMatchObject({ state: "failed", errorCode: "words_withheld" });
    expect(stored()).not.toContain("zebrafruit");
  });
});

describe("a filtered adult's own filters hold their songs as sung", () => {
  const filter = (kinds: string[]) => expect(setValue(people.owner, `person:${people.owner.id}`, "content.filters", kinds).ok).toBe(true);
  test("an adult with no filters is untouched; with a filter the words and the sung transcript are held, with a neutral line and no mention of filtering", async () => {
    fake.transcript = () => "oh damn the rain zebrafruit";
    const plain = await makeSong(people.owner, { description: "an original folk song", lyrics: LYRICS, title: "Pancakes" });
    expect(plain.job?.state).toBe("done");
    filter(["swearing"]);
    const protections = musicProtections({ actor: people.owner, band: "adult" });
    expect((await protections.checkWords({ lyrics: "oh damn the rain" })).ok).toBe(false);
    expect((await protections.checkWords({ lyrics: "oh the rain" })).ok).toBe(true);
    fake.submitted.length = 0;
    const requested = await makeSong(people.owner, { description: "an original folk song", lyrics: "[Verse]\noh damn the rain", title: "Rain" });
    expect(requested.id).toBeUndefined();
    expect(requested.text.toLowerCase()).not.toContain("filter");
    expect(fake.submitted).toHaveLength(0);
    const sung = await makeSong(people.owner, { description: "an original folk song", lyrics: LYRICS, title: "Pancakes 2" });
    expect(sung.job).toMatchObject({ state: "failed", errorCode: "words_withheld", errorLine: SUNG_WITHHELD_LINE, fileId: null });
    expect(fake.deleted.length).toBeGreaterThan(0);
    expect(stored()).not.toContain("zebrafruit");
  });
  test("an adult's filters hold new sung versions, never a trim or fade of a song already delivered", async () => {
    const plain = await makeSong(people.owner, { description: "an original folk song", lyrics: "[Verse]\noh damn the rain", title: "Rain" });
    expect(plain.job?.state).toBe("done");
    filter(["swearing"]);
    fake.submitted.length = 0;
    const remade = await editSong(people.owner, plain.state.conversationId, { change: "remake" });
    expect(remade.id).toBeUndefined();
    expect(remade.text.toLowerCase()).not.toContain("filter");
    expect(fake.submitted).toHaveLength(0);
    const trimmed = await editSong(people.owner, plain.state.conversationId, { change: "trim", from_s: 1, to_s: 10 });
    expect(trimmed.id).toBeDefined();
  });
  test("a filtered adult's song with no transcript is delivered as before, and a clean transcript delivers it", async () => {
    filter(["swearing", "gore"]);
    fake.transcript = undefined;
    expect((await makeSong(people.owner, { description: "an original folk song", lyrics: LYRICS, title: "A" })).job?.state).toBe("done");
    fake.transcript = () => "morning light warm and bright";
    expect((await makeSong(people.owner, { description: "an original folk song", lyrics: LYRICS, title: "B" })).job?.state).toBe("done");
  });
});

describe("an edit's song is a MusicJob like any other", () => {
  test("the stored job of a child's edit names its parent, which is the child's own song", async () => {
    const first = await makeSong(people.child, { description: "a happy song about rain" });
    const edited = await editSong(people.child, first.state.conversationId, { change: "variation" });
    const job = edited.job as MusicJob;
    expect(job.parentFileId).toBe(first.job!.fileId);
  });
});
