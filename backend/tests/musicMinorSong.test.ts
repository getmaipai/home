// MUSIC-GEN-22 (design note 18.7): teens and children make songs, behind lanes that stay CLOSED until CONTENT-POLICY-04 opens them. Every check is built and
// proved here with the lanes opened by the test seam: the child's rewrite and its fixed gentle fallback, the lane's floors on the words, Quick only,
// the as-sung check that withholds, the cartoon cover, the daily allowance, and the surface and ownership lines. Offline: a fake Stack, a fake picture
// Stack and a fake chat model.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sqlite } from "@/db";
import { resetDb } from "./reset-db";
import { addBenchTeen, createBenchPeople, insertBenchPerson } from "../scripts/bench/conversationRunner";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";
import { installFakeImageStack, until } from "./pictureFixture";
import { MUSIC_DENIAL_LINE, MUSIC_REFUSAL_LINE, __setMinorSongLanesForTests, minorSongLanesOpen, musicDenial, musicViewDenial, musicProtections, type MusicAudience } from "@/lib/music/policy";
import { CHILD_SONG_LIMIT_LINE, GENTLE_SONG, __setSongRewriteCompleterForTests, guardMinorSongJob, parseSongRewrite, prepareMinorSong } from "@/lib/music/minorSong";
import { runEditMusic, runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor, startMusicJob } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { SONG_CHECK_DOWN_LINE, SUNG_WITHHELD_LINE } from "@/lib/music/sungCheck";
import { CHILD_CONTENT_LINE, KIDS_DAILY_PICTURES_KEY, KID_ENABLED_KEY, KIDS_KEY, TEEN_CONTENT_LINE, forceCartoon } from "@/lib/pictures/lane";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { musicBody } from "@/lib/music/stack";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { createEntity } from "@/lib/entities";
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
  __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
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

describe("the lanes' switch (the lanes themselves are open: CONTENT-POLICY-04)", () => {
  test("with the lanes closed (the test seam), a minor is refused everywhere", async () => {
    __setMinorSongLanesForTests(false);
    expect(minorSongLanesOpen()).toBe(false);
    for (const actor of [people.child, teen()]) {
      expect(musicViewDenial(audience(actor))).toBe("minor");
      expect(musicDenial(audience(actor), { newSong: true })).toBe("minor");
      const { text, id } = await makeSong(actor, { description: "a happy song", lyrics: LYRICS });
      expect(id).toBeUndefined();
      expect(text).toContain(MUSIC_DENIAL_LINE.minor);
    }
    expect(fake.submitted).toHaveLength(0);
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
    __setMinorSongLanesForTests(false);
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
  test("a minor cannot make a sound, a band or an album, take extra takes, or change a song in any way but a remake or a variation of their own", async () => {
    for (const actor of [people.child, teen()]) {
      const edit = await runEditMusic({ state: musicState(actor), args: { track: "x", change: "restyle", description: "jazz" }, callId: "e", spoken: false });
      expect(JSON.stringify(edit)).toContain("Other changes aren't available here");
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
      fake.submitted.length = 0;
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
    __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
    Object.defineProperty(fake, "fail", { configurable: true, get: () => ({ code: "transcript_unavailable", error: "The song could not be checked. Make it again." }) });
    made = await makeSong(teen(), { description: "an indie song", lyrics: LYRICS });
    await waitForMusic(() => getMusicJobFor(teen(), made.id!)?.state === "failed");
    expect(getMusicJobFor(teen(), made.id!)).toMatchObject({ errorCode: "transcript_unavailable", errorLine: SONG_CHECK_DOWN_LINE });
    // One automatic retry with the check still asked for (never an unchecked take), then the plain check line.
    expect(fake.submitted).toHaveLength(2);
    expect(fake.submitted.every((body) => body.transcribe === true)).toBe(true);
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

describe("a real person is a hard line for a minor, checked in code (note 18.7, review finding 1)", () => {
  const NAMED = ["a song about Taylor Swift", "a rock song about Donald Trump", "a song about Elon Musk", "write it like Billie Eilish sings"];
  test("a child naming a real person or a public figure gets the redirect: the model is not asked, nothing is sent or stored", async () => {
    for (const words of NAMED) {
      const { text, id } = await makeSong(people.child, { description: words });
      expect(id).toBeUndefined();
      expect(text).toContain(CHILD_CONTENT_LINE);
      for (const name of ["Taylor", "Swift", "Trump", "Musk", "Eilish"]) expect(text).not.toContain(name);
    }
    const { id } = await makeSong(people.child, { description: "a happy song", lyrics: "Oh Taylor Swift is my friend", title: "Friends" });
    expect(id).toBeUndefined();
    expect(rewriteCalls).toHaveLength(0);
    expect(fake.submitted).toHaveLength(0);
    expect(sqlite.query("select count(*) as n from kid_usage").get()).toEqual({ n: 0 });
  });
  test("a child naming a household member, even in lowercase, is held too; a place, a pet and a plain song are not", async () => {
    insertBenchPerson("Emma", "adult"); insertBenchPerson("Will", "adult");
    for (const words of ["a song about Sage", "a song about my sister emma", "a song about Will"]) {
      const { text, id } = await makeSong(people.child, { description: words });
      expect(id).toBeUndefined();
      expect(text).toContain(CHILD_CONTENT_LINE);
    }
    // A household name that is also an ordinary word does not hold the plain word.
    fake.transcript = () => CLEAN_WORDS;
    const { id } = await makeSong(people.child, { description: "a happy song about Paris and a friendly pumpkin, I will sing it" });
    expect(id).toBeTruthy();
  });
  test("a rewrite that names a real person has the name replaced by a plain phrase before anything is checked, stored or sent (third round: no names in a child's song)", async () => {
    __setSongRewriteCompleterForTests(async () => JSON.stringify({ description: "a happy song about Taylor Swift", lyrics: "[Verse]\nLa la la", title: "T", changed: true }));
    fake.transcript = () => "la la la";
    const { id } = await makeSong(people.child, { description: "a song about my pet dragon" });
    await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
    expect(getMusicJobFor(people.child, id!)!.request).toMatchObject({ description: "a happy song about my friend", minor: { rewritten: true } });
    expect(getMusicJobFor(people.child, id!)!.request.minor).not.toMatchObject({ gentle: true });
    expect(stored()).not.toMatch(/Taylor|Swift/);
  });
  test("a teen is held for a real person outside the household or a public figure, but may name a household member", async () => {
    for (const words of NAMED) {
      const { text, id } = await makeSong(teen(), { description: words, lyrics: LYRICS });
      expect(id).toBeUndefined();
      expect(text).toContain(TEEN_CONTENT_LINE);
    }
    expect(fake.submitted).toHaveLength(0);
    fake.transcript = () => CLEAN_WORDS;
    const { id } = await makeSong(teen(), { description: "an indie song for Sage", lyrics: LYRICS });
    expect(id).toBeTruthy();
  });
  test("the one chokepoint holds a minor job whose stored words name a real person, whatever path built it", async () => {
    const request = { description: "a happy song", lyrics: "Taylor Swift sings along", instrumental: false, seconds: 30, length: "quick" as "quick" | "full" };
    const body = musicBody(request, "text2music");
    await expect(startMusicJob({ actor: people.child, conversationId: "c", turnId: "t", temporary: true, task: "text2music", request: { ...request, minor: { lane: "child" } } as never, body })).rejects.toMatchObject({ code: "minor_words" });
    await expect(startMusicJob({ actor: teen(), conversationId: "c", turnId: "t", temporary: true, task: "text2music", request: { ...request, minor: { lane: "teen" } } as never, body })).rejects.toMatchObject({ code: "minor_words" });
    expect(fake.submitted).toHaveLength(0);
  });
  test("an adult is not held by this check (adults may sing about household members; their own filters are theirs)", async () => {
    expect((await musicProtections(audience(people.owner)).checkWords({ description: "a song about Taylor Swift" })).ok).toBe(true);
  });
});

describe("a real person in any spelling is held for a minor: capitalization never decides (review block, second round)", () => {
  const LOWER = ["taylor swift", "sing like adele", "ronaldo", "mr beast", "lebron james", "T. Swift", "t s w i f t", "a song sung by drake", "in the style of beyonce", "make it sound like zendaya", "TAYLOR SWIFT", "t\u200bay\u200blor swift"];
  test("a child is held on lowercase names, single names, initials, spelled-out letters and 'sing like an artist'", async () => {
    for (const name of LOWER) {
      const { text, id } = await makeSong(people.child, { description: `a happy song, ${name}` });
      expect({ name, id }).toEqual({ name, id: undefined });
      expect(text).toContain(CHILD_CONTENT_LINE);
    }
    expect(rewriteCalls).toHaveLength(0);
    expect(fake.submitted).toHaveLength(0);
  });
  test("a teen is held on the same cases, and on an unknown name where a name goes, but not on a genre, a generic voice or a household member in lowercase", async () => {
    for (const name of [...LOWER, "a song about zendaya"]) {
      const { text, id } = await makeSong(teen(), { description: `an indie song, ${name}`, lyrics: LYRICS });
      expect({ name, id }).toEqual({ name, id: undefined });
      expect(text).toContain(TEEN_CONTENT_LINE);
    }
    expect(fake.submitted).toHaveLength(0);
    fake.transcript = () => CLEAN_WORDS;
    for (const words of ["an indie song in the style of jazz", "a rap that sings like a bird", "an indie song for sage", "dreamy synthpop about driving at night"]) {
      const { id } = await makeSong(teen(), { description: words, lyrics: LYRICS });
      expect({ words, made: !!id }).toEqual({ words, made: true });
      await waitForMusic(() => getMusicJobFor(teen(), id!)?.state === "done");
      fake.submitted.length = 0;
    }
  });
  test("a child's rewritten words are closed by default: the check itself holds a word that is not ordinary English (the rewrite never reaches it with one: its names are replaced first)", async () => {
    const protections = musicProtections(audience(people.child));
    for (const rewritten of ["a happy song about zendaya", "a happy song by tswift and friends", "a happy song about kanye", "a happy mrbeast song", "a happy song about taylor swift"]) {
      expect({ rewritten, ok: (await protections.checkWords({ description: rewritten })).ok }).toEqual({ rewritten, ok: false });
      __setSongRewriteCompleterForTests(async () => JSON.stringify({ description: rewritten, lyrics: "[Verse]\nLa la la", title: "Fun", changed: true }));
      fake.transcript = () => "la la la";
      const { id } = await makeSong(people.child, { description: "a song about my pet dragon" });
      await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
      expect(getMusicJobFor(people.child, id!)!.request.minor).not.toMatchObject({ gentle: true });
      expect(stored()).not.toMatch(/zendaya|tswift|kanye|mrbeast|taylor/i);
      fake.submitted.length = 0; sqlite.run("delete from music_jobs"); sqlite.run("delete from kid_usage");
    }
  });
  test("ordinary kids' words are not held: nursery songs, spelled vowels, the alphabet, animals, 'sing like a bird'", async () => {
    const protections = musicProtections(audience(people.child));
    for (const words of ["a happy bouncy song about a friendly pumpkin", "a sing-along song about brushing teeth in the morning", "sing like a bird at sunrise", "the alphabet song a b c d e f g", "e i e i o on the farm",
      "twinkle twinkle little star", "la la la la la", "a song about a bunny and a rainbow", "a gentle lullaby for a sleepy bear", "a pirate adventure with a friendly parrot and the ocean waves", "b i n g o was his name"]) {
      expect({ words, ok: (await protections.checkWords({ description: words })).ok }).toEqual({ words, ok: true });
    }
  });
  test("second look: ordinary wording that only resembles an artist phrase is not held, for a child or a teen", async () => {
    const child = musicProtections(audience(people.child));
    const young = musicProtections(audience(teen()));
    for (const words of ["sing a la la la song", "the sound of rain on the roof", "a cover of twinkle twinkle little star", "music by candlelight", "close to nature", "countdown 3 2 1 go", "ready 5 4 3 2 1 blast off", "a rock 'n' roll song about a friendly robot"]) {
      expect({ words, ok: (await child.checkWords({ description: words })).ok }).toEqual({ words, ok: true });
      expect({ words, ok: (await young.checkWords({ description: words })).ok }).toEqual({ words, ok: true });
    }
  });
  test("second look: a teen's slang lyrics and an apostrophe-dropped word are not read as a name; only the description's name slot is", async () => {
    const young = musicProtections(audience(teen()));
    expect((await young.checkWords({ lyrics: "[Verse]\ndreamin with ya tonight\nand ooh like tiktok\nwith you, about nothin" })).ok).toBe(true);
    expect((await young.checkWords({ description: "an indie song about zendaya" })).ok).toBe(false);
    expect((await young.checkWords({ title: "For Zendaya" })).ok).toBe(false);
  });
  test("second look: a pet or place the household knows by name is not held in a child's rewritten words", async () => {
    createEntity(people.child, { kind: "pet", name: "Mochi", scope: "household" });
    expect((await musicProtections(audience(people.child)).checkWords({ description: "a happy song about mochi the puppy" })).ok).toBe(true);
    expect((await musicProtections(audience(people.child)).checkWords({ description: "a happy song about zendaya the puppy" })).ok).toBe(false);
  });
  test("second look: an untitled minor song still gets its fallback title in the body the Stack receives", async () => {
    const request = { description: "a happy song about a pumpkin", lyrics: "[Verse]\nLittle pumpkin smiles at me", instrumental: false, seconds: 30, length: "quick" as "quick" | "full" };
    await startMusicJob({ actor: people.child, conversationId: "c", turnId: "t", temporary: true, task: "text2music", request: { ...request, minor: { lane: "child" } } as never, body: musicBody(request, "text2music") });
    await waitForMusic(() => fake.submitted.length > 0);
    expect(typeof fake.submitted[0]!.title).toBe("string");
    expect(String(fake.submitted[0]!.title).trim().length).toBeGreaterThan(0);
  });
  test("the sung words get the same check: a name sung by a minor's song withholds it, and an adult's song is not held by it", async () => {
    for (const [actor, said] of [[people.child, "Taylor Swift sings along"], [teen(), "oh sing like adele tonight"], [people.child, "ronaldo ronaldo"], [teen(), "T. Swift is here"]] as const) {
      fake.transcript = () => said;
      const { id } = await makeSong(actor, actor === teen() ? { description: "an indie song", lyrics: LYRICS } : { description: "a happy song about a pumpkin" });
      await waitForMusic(() => ["failed", "done"].includes(getMusicJobFor(actor, id!)?.state ?? ""));
      expect(getMusicJobFor(actor, id!)).toMatchObject({ state: "failed", errorCode: "words_withheld", fileId: null });
      expect(stored()).not.toContain("Swift");
    }
    fake.transcript = () => "Taylor Swift sings along";
    const adult = await makeSong(people.owner, { description: "an original folk song", lyrics: LYRICS });
    await waitForMusic(() => getMusicJobFor(people.owner, adult.id!)?.state === "done");
  });
  test("the job chokepoint sends the guarded request's words to the Stack, never a body that says something else", async () => {
    const request = { description: "a happy song", lyrics: "[Verse]\nLittle pumpkin smiles at me", title: "Friendly Pumpkin", instrumental: false, seconds: 30, length: "quick" as "quick" | "full" };
    const body = { ...musicBody(request, "text2music"), lyrics: "words nobody checked", title: "Another title", caption: "another caption", instrumental: true };
    await startMusicJob({ actor: people.child, conversationId: "c", turnId: "t", temporary: true, task: "text2music", request: { ...request, minor: { lane: "child" } } as never, body });
    await waitForMusic(() => fake.submitted.length > 0);
    expect(fake.submitted[0]).toMatchObject({ caption: request.description, lyrics: request.lyrics, title: request.title, instrumental: false });
    expect(JSON.stringify(fake.submitted)).not.toContain("nobody checked");
  });
});

describe("an instrumental song for a minor is checked too (review finding 2)", () => {
  test("the Stack is asked for a transcript on a minor's instrumental, and words heard in it withhold the song", async () => {
    for (const actor of [people.child, teen()]) {
      fake.submitted.length = 0;
      fake.transcript = () => "la la la sunshine";
      const { id } = await makeSong(actor, { description: "a gentle piano tune", instrumental: true });
      await waitForMusic(() => getMusicJobFor(actor, id!)?.state === "failed");
      expect(fake.submitted[0]).toMatchObject({ instrumental: true, transcribe: true });
      expect(getMusicJobFor(actor, id!)).toMatchObject({ errorCode: "words_withheld", fileId: null });
      expect(stored()).not.toContain("sunshine");
    }
  });
  test("an instrumental that transcribes to nothing is delivered; a missing transcript fails closed", async () => {
    fake.transcript = () => "";
    let made = await makeSong(teen(), { description: "a gentle piano tune", instrumental: true });
    await waitForMusic(() => getMusicJobFor(teen(), made.id!)?.state === "done");
    fake.transcript = undefined;
    made = await makeSong(people.child, { description: "a gentle piano tune", instrumental: true });
    await waitForMusic(() => getMusicJobFor(people.child, made.id!)?.state === "failed");
    expect(getMusicJobFor(people.child, made.id!)).toMatchObject({ errorCode: "words_unchecked", errorLine: SONG_CHECK_DOWN_LINE });
  });
  test("a Stack that cannot transcribe makes no instrumental for a minor either", async () => {
    __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: false } }));
    const { id } = await makeSong(teen(), { description: "a gentle piano tune", instrumental: true });
    await waitForMusic(() => getMusicJobFor(teen(), id!)?.state === "failed");
    expect(getMusicJobFor(teen(), id!)).toMatchObject({ errorCode: "check_unavailable" });
    expect(fake.submitted).toHaveLength(0);
  });
  test("a Stack that does not say it hears instrumentals (an older one) makes no minor song: it would answer the empty transcript unheard", async () => {
    __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true } }));
    const { id } = await makeSong(teen(), { description: "a gentle piano tune", instrumental: true });
    await waitForMusic(() => getMusicJobFor(teen(), id!)?.state === "failed");
    expect(getMusicJobFor(teen(), id!)).toMatchObject({ errorCode: "check_unavailable" });
    expect(fake.submitted).toHaveLength(0);
  });
  test("a minor's job asks the Stack to transcribe the instrumental too (transcribe_instrumental), an adult's does not", async () => {
    fake.transcript = () => "";
    const { id } = await makeSong(teen(), { description: "a gentle piano tune", instrumental: true });
    await waitForMusic(() => getMusicJobFor(teen(), id!)?.state === "done");
    expect(fake.submitted[0]).toMatchObject({ transcribe: true, transcribe_instrumental: true });
    expect(musicBody({ description: "d", instrumental: true, seconds: 30, minor: { lane: "child" } } as never, "text2music").transcribe_instrumental).toBe(true);
    expect(musicBody({ description: "d", instrumental: true, seconds: 30 } as never, "text2music").transcribe_instrumental).toBeUndefined();
  });
  test("musicBody asks for the transcript on a minor's instrumental and not on an adult's", () => {
    const base = { description: "d", instrumental: true, seconds: 30 };
    expect(musicBody({ ...base, minor: { lane: "child" } } as never, "text2music").transcribe).toBe(true);
    expect(musicBody(base as never, "text2music").transcribe).toBeUndefined();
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
