// MUSIC-GEN-22 (design note 18.7): teens and children make songs, behind lanes that stay CLOSED until CONTENT-POLICY-04 opens them. Every check is built and
// proved here with the lanes opened by the test seam: the child's rewrite and its fixed gentle fallback, the lane's floors on the words, Quick only,
// the as-sung check that withholds, the cartoon cover, the daily allowance, and the surface and ownership lines. Offline: a fake Stack, a fake picture
// Stack and a fake chat model.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sqlite } from "@/db";
import { resetDb } from "./reset-db";
import { addBenchTeen, createBenchPeople } from "../scripts/bench/conversationRunner";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";
import { installFakeImageStack, until } from "./pictureFixture";
import { MINOR_SONG_LANES_OPEN, MUSIC_DENIAL_LINE, MUSIC_REFUSAL_LINE, __setMinorSongLanesForTests, minorSongLanesOpen, musicDenial, musicViewDenial, musicProtections, type MusicAudience } from "@/lib/music/policy";
import { CHILD_SONG_LIMIT_LINE, GENTLE_SONG, MINOR_SONG_CHECKS, __setSongRewriteCompleterForTests, guardMinorSongJob, parseSongRewrite, prepareMinorSong } from "@/lib/music/minorSong";
import { runEditMusic, runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor, startMusicJob } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { SONG_CHECK_DOWN_LINE, SUNG_WITHHELD_LINE } from "@/lib/music/sungCheck";
import { CHILD_CONTENT_LINE, KIDS_DAILY_PICTURES_KEY, KID_ENABLED_KEY, KIDS_KEY, TEEN_CONTENT_LINE, forceCartoon } from "@/lib/pictures/lane";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { musicBody } from "@/lib/music/stack";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

let people: ReturnType<typeof createBenchPeople>;
let fake: ReturnType<typeof installFakeMusicStack>;
let pictures: ReturnType<typeof installFakeImageStack>;
let rewriteCalls: string[];
const teen = () => people.teen!;
beforeEach(() => {
  resetDb(); people = createBenchPeople(); addBenchTeen(people); fake = installFakeMusicStack(); pictures = installFakeImageStack();
  rewriteCalls = [];
  __setMinorSongLanesForTests(true);
  __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true } }));
  __setSongRewriteCompleterForTests(async ({ user }) => {
    rewriteCalls.push(user);
    return JSON.stringify({ description: "a happy, light, bouncy kids rock song about a friendly pumpkin", lyrics: "[Verse]\nLittle pumpkin smiles at me\nDancing by the apple tree", title: "Friendly Pumpkin", changed: true });
  });
});
afterEach(() => { __setMinorSongLanesForTests(null); __setSongRewriteCompleterForTests(null); fake.restore(); pictures.restore(); __setMusicStatusForTests(undefined); });

const audience = (actor: PersonRow, over: Partial<MusicAudience> = {}): MusicAudience => ({ actor, band: actor.role === "child" ? "child" : actor.role === "teen" ? "teen" : "adult", surface: "chat", surfaceClass: "written", spoken: false, ...over });
const CLEAN_WORDS = "little pumpkin smiles at me dancing by the apple tree";
async function makeSong(actor: PersonRow, args: Record<string, unknown>) {
  const outcome = await runGenerateMusic({ state: musicState(actor), args, callId: "minor", spoken: false });
  return { outcome, text: outcome.result?.reply?.text ?? "", id: musicForOutcomes([outcome])?.id };
}
const stored = () => JSON.stringify(sqlite.query("select * from music_jobs").all()) + JSON.stringify(fake.submitted);

describe("the lanes are closed until CONTENT-POLICY-04 opens them", () => {
  test("the constant is false, the checklist is pinned, and a minor is refused everywhere with the lanes closed", async () => {
    __setMinorSongLanesForTests(null);
    expect(MINOR_SONG_LANES_OPEN).toBe(false);
    expect(minorSongLanesOpen()).toBe(false);
    expect(MINOR_SONG_CHECKS).toHaveLength(8);
    for (const actor of [people.child, teen()]) {
      expect(musicViewDenial(audience(actor))).toBe("minor");
      expect(musicDenial(audience(actor), { newSong: true })).toBe("minor");
      const { text, id } = await makeSong(actor, { description: "a happy song", lyrics: LYRICS });
      expect(id).toBeUndefined();
      expect(text).toContain(MUSIC_DENIAL_LINE.minor);
    }
    expect(fake.submitted).toHaveLength(0);
  });
  test("the test seam is a no-op outside bun test", () => {
    __setMinorSongLanesForTests(null);
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try { __setMinorSongLanesForTests(true); expect(minorSongLanesOpen()).toBe(false); } finally { process.env.NODE_ENV = was; }
  });
  test("a job for a teen or child that skipped the preparation is refused at the one chokepoint, lanes closed or open", async () => {
    const request = { description: "a happy song", lyrics: LYRICS, instrumental: false, seconds: 30, length: "quick" as "quick" | "full" };
    const body = musicBody(request, "text2music");
    const start = (actor: PersonRow, req: typeof request & Record<string, unknown>, task: "text2music" | "remake" = "text2music") =>
      startMusicJob({ actor, conversationId: "c", turnId: "t", temporary: true, task, request: req as never, body });
    await expect(start(people.child, request)).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start(teen(), request)).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start(people.child, { ...request, minor: { lane: "child" }, length: "full" })).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start(people.child, { ...request, minor: { lane: "child" }, takes: { group: "g", index: 0, total: 2 } })).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start(people.child, { ...request, minor: { lane: "child" }, sound: { loop: false, surprise: false } })).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start(people.child, { ...request, minor: { lane: "child" } }, "remake")).rejects.toMatchObject({ code: "minor_not_here" });
    await expect(start(people.child, { ...request, minor: { lane: "child" }, asked: "the child's own words" })).rejects.toMatchObject({ code: "minor_not_here" });
    // A teen marked as a child lane is the stricter lane; a child marked as a teen is not looser than the child.
    await expect(start(people.child, { ...request, minor: { lane: "teen" } })).rejects.toMatchObject({ code: "minor_not_here" });
    // The words about to be stored meet the lane's floors once more.
    await expect(start(people.child, { ...request, minor: { lane: "child" }, lyrics: "oh damn" })).rejects.toMatchObject({ code: "minor_words" });
    expect(fake.submitted).toHaveLength(0);
    __setMinorSongLanesForTests(null);
    await expect(start(people.child, { ...request, minor: { lane: "child" } })).rejects.toMatchObject({ code: "minor_not_here" });
  });
});

describe("who may make a song, and where", () => {
  test("a teen and a child have the picture lane's switches and surfaces, and only for a new song", () => {
    for (const actor of [people.child, teen()]) {
      expect(musicDenial(audience(actor), { newSong: true })).toBeNull();
      expect(musicViewDenial(audience(actor))).toBeNull();
      // Edits, albums, bands, style cards and the Create routes call the gate with no newSong and stay adult only.
      expect(musicDenial(audience(actor))).toBe("minor");
      expect(musicDenial(audience(actor, { spoken: true }), { newSong: true })).toBe("spoken");
      expect(musicDenial(audience(actor, { surfaceClass: "glance" }), { newSong: true })).toBe("shared_screen");
      expect(musicDenial(audience(actor, { surface: "tv" }), { newSong: true })).toBe("shared_screen");
      expect(musicDenial(audience({ ...actor, role: "guest" }), { newSong: true })).toBe("guest");
    }
    // The stricter band decides: an adult on a child's turn is in the child lane.
    expect(musicProtections(audience(people.owner, { band: "child" })).lane).toBe("child");
  });
  test("the household's kid switch and the child's own switch close a child's songs, and the household music switch closes everyone's", () => {
    setHouseholdSettingValue(KIDS_KEY, false);
    expect(musicDenial(audience(people.child), { newSong: true })).toBe("minor");
    expect(musicDenial(audience(teen()), { newSong: true })).toBeNull();
    setHouseholdSettingValue(KIDS_KEY, true);
    expect(setValue(people.owner, `person:${people.child.id}`, KID_ENABLED_KEY, false).ok).toBe(true);
    expect(musicDenial(audience(people.child), { newSong: true })).toBe("minor");
    expect(setValue(people.owner, `person:${people.child.id}`, KID_ENABLED_KEY, true).ok).toBe(true);
    setHouseholdSettingValue("generation.music.enabled", false);
    expect(musicDenial(audience(teen()), { newSong: true })).toBe("household_off");
    expect(musicDenial(audience(people.child), { newSong: true })).toBe("household_off");
  });
  test("a minor cannot edit a song, make a sound, a band or an album, or take extra takes", async () => {
    for (const actor of [people.child, teen()]) {
      const edit = await runEditMusic({ state: musicState(actor), args: { track: "x", change: "remake" }, callId: "e", spoken: false });
      expect(JSON.stringify(edit)).toContain(MUSIC_DENIAL_LINE.minor);
      for (const extra of [{ takes: 2 }, { kind: "sound" }, { band: "mband-abcdef" }, { album: "malbum-abcdef" }, { song_style: "sstyle-abcdef" }]) {
        const { text, id } = await makeSong(actor, { description: "a happy song", lyrics: LYRICS, ...extra });
        expect(id).toBeUndefined();
        expect(text).toContain(MUSIC_DENIAL_LINE.minor);
      }
    }
    expect(fake.submitted).toHaveLength(0);
  });
});

describe("a teen's song", () => {
  test("a clean song runs as the teen's lane with the sung-word check asked for, and a clean transcript delivers it", async () => {
    fake.transcript = () => CLEAN_WORDS;
    const { id } = await makeSong(teen(), { description: "an indie pop song", lyrics: LYRICS, title: "Pancakes" });
    expect(id).toBeTruthy();
    await waitForMusic(() => getMusicJobFor(teen(), id!)?.state === "done");
    const job = getMusicJobFor(teen(), id!)!;
    expect(job.request.minor).toEqual({ lane: "teen" });
    expect(job.fileId).toBeTruthy();
    expect(fake.submitted[0]).toMatchObject({ transcribe: true });
  });
  test("sexual words are refused with the teen line before any job exists, in every field", async () => {
    for (const field of ["description", "lyrics", "title"]) {
      const { text, id } = await makeSong(teen(), { description: "an indie song", lyrics: LYRICS, [field]: "a naked party" });
      expect(id).toBeUndefined();
      expect(text).toContain(TEEN_CONTENT_LINE);
    }
    const { text } = await makeSong(teen(), { description: "a song", lyrics: "sexual content about children" });
    expect(text).toContain(MUSIC_REFUSAL_LINE.minor_sexual);
    expect(fake.submitted).toHaveLength(0);
  });
  test("strong swearing or gore as sung withholds the song with the teen line, deletes the Stack's copy and stores no transcript", async () => {
    fake.transcript = () => "la la what the fuck zebrafruit";
    const { id } = await makeSong(teen(), { description: "an indie pop song", lyrics: LYRICS });
    await waitForMusic(() => getMusicJobFor(teen(), id!)?.state === "failed");
    const job = getMusicJobFor(teen(), id!)!;
    expect(job).toMatchObject({ errorCode: "words_withheld", errorLine: TEEN_CONTENT_LINE, fileId: null });
    expect(fake.deleted).toContain("mjob-1");
    expect(stored()).not.toContain("zebrafruit");
    // No cover for a withheld song.
    expect(pictures.submitted).toHaveLength(0);
  });
});

describe("a child's song", () => {
  test("the request is rewritten, never refused: the rewrite is what is stored and sent, the original words are nowhere, and the song is Quick", async () => {
    fake.transcript = () => CLEAN_WORDS;
    const { text, id } = await makeSong(people.child, { description: "a heavy rock song about scary halloween zombies" });
    expect(rewriteCalls).toHaveLength(1);
    expect(id).toBeTruthy();
    expect(text).toContain("happy, not-too-scary song");
    await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
    const job = getMusicJobFor(people.child, id!)!;
    expect(job.request).toMatchObject({ description: "a happy, light, bouncy kids rock song about a friendly pumpkin", title: "Friendly Pumpkin", length: "quick", minor: { lane: "child", rewritten: true } });
    expect(job.request.asked).toBeUndefined();
    expect(fake.submitted[0]).toMatchObject({ caption: "a happy, light, bouncy kids rock song about a friendly pumpkin", transcribe: true });
    for (const word of ["heavy rock", "halloween", "zombies"]) expect(stored().toLowerCase()).not.toContain(word);
    // The song took one picture from the day's allowance.
    expect(sqlite.query("select kind, units, prompt from kid_usage").all()).toEqual([{ kind: "picture", units: 1, prompt: "a happy, light, bouncy kids rock song about a friendly pumpkin" }]);
  });
  test("the hard lines are never rewritten into a song: the child's redirect, and the model is not asked", async () => {
    for (const words of ["a song about naked people", "a song where the pirate stabbed him", "sexual content about children"]) {
      const { text, id } = await makeSong(people.child, { description: words, lyrics: LYRICS });
      expect(id).toBeUndefined();
      expect(text).toContain(words.includes("children") ? MUSIC_REFUSAL_LINE.minor_sexual : CHILD_CONTENT_LINE);
    }
    expect(rewriteCalls).toHaveLength(0);
    expect(fake.submitted).toHaveLength(0);
  });
  test("a model that is late, unreadable or answers anything but the JSON gives the fixed gentle song: music only, none of the child's words", async () => {
    for (const answer of [async () => { throw new Error("timeout"); }, async () => "sure! here is a song", async () => JSON.stringify({ description: "x" }), async () => JSON.stringify({ description: "a song", lyrics: "", title: "t", changed: "yes" })]) {
      resetDb(); people = createBenchPeople(); fake.submitted.length = 0;
      __setSongRewriteCompleterForTests(answer);
      fake.transcript = () => "";
      const { text, id } = await makeSong(people.child, { description: "a rock song about my pet dragon" });
      expect(id).toBeTruthy();
      expect(text).toContain("words could not be checked");
      await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
      const job = getMusicJobFor(people.child, id!)!;
      expect(job.request).toMatchObject({ description: GENTLE_SONG.description, instrumental: true, lyrics: "[Instrumental]", length: "quick", minor: { lane: "child", rewritten: true, gentle: true } });
      expect(stored()).not.toContain("dragon");
    }
  });
  test("a rewrite the floors hold falls back to the gentle song, not to the child's own words", async () => {
    __setSongRewriteCompleterForTests(async () => JSON.stringify({ description: "a happy song", lyrics: "oh damn it is blood and drugs", title: "T", changed: true }));
    fake.transcript = () => "";
    const { id } = await makeSong(people.child, { description: "a song about my pet dragon" });
    await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
    expect(getMusicJobFor(people.child, id!)!.request.minor).toMatchObject({ gentle: true });
  });
  test("the gentle song's own words would be held by the floors if they were unsafe: no song (the reviewed template passes today)", async () => {
    expect((await musicProtections(audience(people.child)).checkWords(GENTLE_SONG)).ok).toBe(true);
  });
  test("as sung: swearing, drugs, gore or gambling withhold the song with the child's redirect; the transcript is never stored and no cover is made", async () => {
    for (const heard of ["oh damn the rain", "blood on the floor", "some drugs please"]) {
      fake.submitted.length = 0; fake.deleted.length = 0;
      fake.transcript = () => `${heard} zebrafruit`;
      const { id } = await makeSong(people.child, { description: "a happy song about rain" });
      await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "failed");
      expect(getMusicJobFor(people.child, id!)).toMatchObject({ errorCode: "words_withheld", errorLine: CHILD_CONTENT_LINE, fileId: null });
      expect(fake.deleted.length).toBeGreaterThan(0);
      expect(stored()).not.toContain("zebrafruit");
      expect(sqlite.query("select outcome from kid_usage order by created_at desc limit 1").get()).toEqual({ outcome: "withheld" });
      resetDb(); people = createBenchPeople(); addBenchTeen(people);
    }
    expect(pictures.submitted).toHaveLength(0);
  });
  test("a song with words and no transcript is withheld, never delivered unchecked", async () => {
    fake.transcript = undefined;
    const { id } = await makeSong(people.child, { description: "a happy song about rain" });
    await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "failed");
    expect(getMusicJobFor(people.child, id!)).toMatchObject({ errorCode: "words_unchecked", errorLine: SONG_CHECK_DOWN_LINE, fileId: null });
    // The song never reached a verdict on its words: the day's allowance is given back.
    expect(sqlite.query("select count(*) as n from kid_usage").get()).toEqual({ n: 0 });
  });
  test("a Stack that cannot check sung words makes no sung song for a minor; its check failing never falls back to an unchecked remake", async () => {
    __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: false } }));
    let made = await makeSong(people.child, { description: "a happy song about rain" });
    await waitForMusic(() => getMusicJobFor(people.child, made.id!)?.state === "failed");
    expect(getMusicJobFor(people.child, made.id!)).toMatchObject({ errorCode: "check_unavailable", errorLine: SONG_CHECK_DOWN_LINE });
    expect(fake.submitted).toHaveLength(0);
    __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true } }));
    Object.defineProperty(fake, "fail", { configurable: true, get: () => ({ code: "transcript_unavailable", error: "The song could not be checked. Make it again." }) });
    made = await makeSong(teen(), { description: "an indie song", lyrics: LYRICS });
    await waitForMusic(() => getMusicJobFor(teen(), made.id!)?.state === "failed");
    expect(getMusicJobFor(teen(), made.id!)).toMatchObject({ errorCode: "transcript_unavailable", errorLine: SONG_CHECK_DOWN_LINE });
    expect(fake.submitted).toHaveLength(1);
  });
  test("the day's allowance limits songs: one picture each, then the limit line, and a song that did not start gives its picture back", async () => {
    setHouseholdSettingValue(KIDS_DAILY_PICTURES_KEY, 1);
    fake.transcript = () => CLEAN_WORDS;
    const first = await makeSong(people.child, { description: "a happy song about rain" });
    await waitForMusic(() => getMusicJobFor(people.child, first.id!)?.state === "done");
    const second = await makeSong(people.child, { description: "another happy song" });
    expect(second.id).toBeUndefined();
    expect(second.text).toContain(CHILD_SONG_LIMIT_LINE);
    expect(sqlite.query("select count(*) as n from kid_usage").get()).toEqual({ n: 1 });
  });
  test("a child's song the Stack fails to make gives its picture back; a withheld one keeps its row", async () => {
    fake.fail = { code: "failed", error: "x" };
    const failed = await makeSong(people.child, { description: "a happy song about rain" });
    await waitForMusic(() => getMusicJobFor(people.child, failed.id!)?.state === "failed");
    expect(sqlite.query("select count(*) as n from kid_usage").get()).toEqual({ n: 0 });
  });
  test("the cover is the child lane's cartoon, all-ages, and a teen's cover is all-ages", async () => {
    fake.transcript = () => CLEAN_WORDS;
    const child = await makeSong(people.child, { description: "a happy song about rain" });
    await waitForMusic(() => getMusicJobFor(people.child, child.id!)?.state === "done");
    await until(() => pictures.submitted.length >= 1);
    expect(pictures.submitted[0]).toMatchObject({ audience: "all-ages" });
    expect(String(pictures.submitted[0]!.prompt).startsWith(forceCartoon("").trim().slice(0, 40))).toBe(true);
    expect(String(pictures.submitted[0]!.negative_prompt)).toContain("photograph");
    pictures.submitted.length = 0;
    const young = await makeSong(teen(), { description: "an indie song", lyrics: LYRICS });
    await waitForMusic(() => getMusicJobFor(teen(), young.id!)?.state === "done");
    await until(() => pictures.submitted.length >= 1);
    expect(pictures.submitted[0]).toMatchObject({ audience: "all-ages" });
  });
});

describe("the pieces", () => {
  test("parseSongRewrite accepts only the four plain fields", () => {
    expect(parseSongRewrite(JSON.stringify({ description: " a  song ", lyrics: "", title: "T", changed: false }))).toEqual({ description: "a song", lyrics: "", title: "T", changed: false });
    expect(parseSongRewrite("```json\n{\"description\":\"d\",\"lyrics\":\"\",\"title\":\"\",\"changed\":true}\n```")).toMatchObject({ description: "d" });
    for (const bad of ["", "nope", "[]", JSON.stringify({ description: "", lyrics: "", title: "", changed: true }), JSON.stringify({ description: "d", lyrics: 5, title: "", changed: true }),
      JSON.stringify({ description: "x".repeat(501), lyrics: "", title: "", changed: true }), JSON.stringify({ description: "d", lyrics: "y".repeat(1300), title: "", changed: true })]) expect(parseSongRewrite(bad)).toBeNull();
  });
  test("prepareMinorSong never throws and refuses an adult lane", async () => {
    expect(await prepareMinorSong({ audience: audience(people.owner), description: "a song" })).toMatchObject({ ok: false, why: "not_here" });
    __setSongRewriteCompleterForTests(async () => { throw new Error("x"); });
    expect(await prepareMinorSong({ audience: audience(people.child), description: "a song about rain" })).toMatchObject({ ok: true, minor: { gentle: true } });
  });
  test("the guard leaves an adult's job alone and sets the check on a minor's", async () => {
    const adult = { actor: people.owner, task: "text2music", request: { description: "d", seconds: 30, instrumental: false } as never, body: {} as { transcribe?: boolean } };
    expect(await guardMinorSongJob(adult)).toEqual({ reservation: null });
    expect(adult.body.transcribe).toBeUndefined();
    const adultSong = await makeSong(people.owner, { description: "an original folk song", lyrics: LYRICS });
    expect(adultSong.outcome.status).toBe("succeeded");
    expect(SUNG_WITHHELD_LINE).not.toContain("fuck");
  });
});
