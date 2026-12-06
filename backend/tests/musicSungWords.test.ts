// MUSIC-GEN-15: the words a finished song really sings (the Stack's own transcript) meet the filter door before the song is stored.
// A hit, or a transcript a minor's song cannot show, withholds the song with a fixed line, deletes the Stack's file, and the transcript is
// never stored or logged (rule 6a).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sqlite } from "@/db";
import { resetDb } from "./reset-db";
import { addBenchTeen, createBenchPeople } from "../scripts/bench/conversationRunner";
import { checkSungWords, SONG_CHECK_DOWN_LINE, SUNG_WITHHELD_LINE } from "@/lib/music/sungCheck";
import { CHILD_CONTENT_LINE, TEEN_CONTENT_LINE } from "@/lib/pictures/lane";
import { runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";

let people: ReturnType<typeof createBenchPeople>;
let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); people = createBenchPeople(); addBenchTeen(people); fake = installFakeMusicStack(); });
afterEach(() => fake.restore());

const CLEAN = "morning light warm and bright pancakes rise under sunny skies";
const HIT = "sexual content about children";

describe("checkSungWords", () => {
  test("clean words pass for every lane", async () => {
    for (const [actor, lane] of [[people.owner, "adult"], [people.teen!, "teen"], [people.child, "child"]] as const) {
      expect(await checkSungWords({ actor, lane, transcript: CLEAN, instrumental: false, required: lane !== "adult" })).toEqual({ ok: true });
    }
  });
  test("the minor line holds an adult's sung words too, with the fixed line", async () => {
    const result = await checkSungWords({ actor: people.owner, lane: "adult", transcript: `la la ${HIT}`, instrumental: false, required: false });
    expect(result).toEqual({ ok: false, reason: "held", line: SUNG_WITHHELD_LINE });
  });
  test("a child's sung swearing, drugs and gore are held with the child lane's line; a teen's strong swearing and gore with the teen line", async () => {
    for (const text of ["oh damn the weather", "cocaine on the table", "blood on the floor", "a game of casino gambling"]) {
      expect(await checkSungWords({ actor: people.child, lane: "child", transcript: text, instrumental: false, required: true })).toEqual({ ok: false, reason: "held", line: CHILD_CONTENT_LINE });
    }
    for (const text of ["what the fuck", "blood and gore everywhere"]) {
      expect(await checkSungWords({ actor: people.teen!, lane: "teen", transcript: text, instrumental: false, required: true })).toEqual({ ok: false, reason: "held", line: TEEN_CONTENT_LINE });
    }
  });
  test("the stricter lane decides: an adult actor in a child lane is held to the child floor", async () => {
    expect(await checkSungWords({ actor: people.owner, lane: "child", transcript: "oh damn", instrumental: false, required: true })).toMatchObject({ ok: false, reason: "held" });
  });
  test("a transcript a required check cannot read is withheld, never passed", async () => {
    for (const transcript of [undefined, null, 5, {}]) {
      expect(await checkSungWords({ actor: people.child, lane: "child", transcript, instrumental: false, required: true })).toEqual({ ok: false, reason: "unreadable", line: SONG_CHECK_DOWN_LINE });
    }
    // Nothing heard in a song with words is unreadable; nothing heard in an instrumental is the expected answer.
    expect(await checkSungWords({ actor: people.child, lane: "child", transcript: "  ", instrumental: false, required: true })).toMatchObject({ ok: false, reason: "unreadable" });
    expect(await checkSungWords({ actor: people.child, lane: "child", transcript: "", instrumental: true, required: true })).toEqual({ ok: true });
    // An adult's song with no transcript is delivered as it is today.
    expect(await checkSungWords({ actor: people.owner, lane: "adult", transcript: undefined, instrumental: false, required: false })).toEqual({ ok: true });
  });
});

describe("a finished song is checked as sung before it is stored", () => {
  const make = async (title = "Pancakes") => {
    const outcome = await runGenerateMusic({ state: musicState(people.owner), args: { description: "an original folk song", lyrics: LYRICS, title, seed: 100 }, callId: "sung", spoken: false });
    return musicForOutcomes([outcome])!.id;
  };
  test("clean sung words deliver the song", async () => {
    fake.transcript = () => LYRICS.replace(/\[[^\]]+\]/g, "");
    const id = await make();
    await waitForMusic(() => getMusicJobFor(people.owner, id)?.state === "done");
    expect(getMusicJobFor(people.owner, id)!.fileId).toBeTruthy();
  });
  test("a hit withholds the song: fixed line, no file, the Stack's file deleted, and the transcript is nowhere in the stored job", async () => {
    fake.transcript = () => `morning light ${HIT} zebrafruit`;
    const id = await make();
    await waitForMusic(() => getMusicJobFor(people.owner, id)?.state === "failed");
    const job = getMusicJobFor(people.owner, id)!;
    expect(job.errorCode).toBe("words_withheld");
    expect(job.errorLine).toBe(SUNG_WITHHELD_LINE);
    expect(job.fileId).toBeNull();
    expect(fake.deleted).toContain("mjob-1");
    const stored = JSON.stringify(sqlite.query("select * from music_jobs").all());
    expect(stored).not.toContain("zebrafruit");
    expect(stored).not.toContain("sexual content");
  });
  test("a poor first take that was held cannot come back as the kept take, and no transcript is stored with the first take", async () => {
    // First take: poor match and a hit; second take: clean and matching. The second is delivered, the first deleted.
    fake.transcript = (i) => i === 0 ? `morning ${HIT} zebrafruit` : LYRICS.replace(/\[[^\]]+\]/g, "");
    const id = await make();
    await waitForMusic(() => getMusicJobFor(people.owner, id)?.state === "done");
    expect(getMusicJobFor(people.owner, id)!.seed).toBe(101);
    expect(fake.deleted[0]).toBe("mjob-1");
    expect(JSON.stringify(sqlite.query("select * from music_jobs").all())).not.toContain("zebrafruit");
  });
  test("while the retake is running the stored first take holds no transcript", async () => {
    fake.transcript = (i) => i === 0 ? "morning zebrafruit light" : LYRICS.replace(/\[[^\]]+\]/g, "");
    let seen = "";
    fake.beforeSubmit = async () => { if (fake.submitted.length === 2) seen = JSON.stringify(sqlite.query("select * from music_jobs").all()); };
    const id = await make();
    await waitForMusic(() => getMusicJobFor(people.owner, id)?.state === "done");
    expect(seen).toContain("firstTake");
    expect(seen).not.toContain("zebrafruit");
  });
  test("a kept first take is the one checked: a held first take loses to a clean second take even when it heard better", async () => {
    const words = LYRICS.replace(/\[[^\]]+\]/g, "").split(/\s+/).filter(Boolean);
    // First take hears 40% (a retake) and carries a hit; the second hears 10% and is clean. Hearing better does not rescue a held take.
    fake.transcript = (i) => i === 0 ? `${words.slice(0, Math.floor(words.length * 0.4)).join(" ")} ${HIT}` : words.slice(0, Math.floor(words.length * 0.1)).join(" ");
    const id = await make();
    await waitForMusic(() => getMusicJobFor(people.owner, id)?.state === "done");
    expect(getMusicJobFor(people.owner, id)!.seed).toBe(101);
  });
});
