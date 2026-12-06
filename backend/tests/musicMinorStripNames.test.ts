// A child's song may contain no proper names at all (note 18.7, third review round). The assumption that a detector recognizes every real person kept failing
// (a famous single name the pronouncing dictionary lists passes; an invented "Benny the Bunny" is held), so for a CHILD the possibility is removed: after the
// kid-friendly rewrite every name-like token in the title, lyrics and caption is replaced by a fixed generic phrase, and only then do the existing checks run.
// Teens keep the current behavior. The lanes stay closed in production (`MINOR_SONG_LANES_OPEN`); the test seam opens them.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sqlite } from "@/db";
import { resetDb } from "./reset-db";
import { addBenchTeen, createBenchPeople, insertBenchPerson } from "../scripts/bench/conversationRunner";
import { installFakeMusicStack, musicState, waitForMusic } from "./musicFixture";
import { installFakeImageStack } from "./pictureFixture";
import { __setMinorSongLanesForTests, musicProtections, type MusicAudience } from "@/lib/music/policy";
import { __setSongRewriteCompleterForTests, prepareMinorSong } from "@/lib/music/minorSong";
import { runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { CHILD_CONTENT_LINE } from "@/lib/pictures/lane";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { stripNamesForChild } from "@/lib/childNames";
import { createEntity } from "@/lib/entities";
import type { PersonRow } from "@/types";

let people: ReturnType<typeof createBenchPeople>;
let fake: ReturnType<typeof installFakeMusicStack>;
let pictures: ReturnType<typeof installFakeImageStack>;
beforeEach(() => {
  resetDb(); people = createBenchPeople(); addBenchTeen(people); fake = installFakeMusicStack(); pictures = installFakeImageStack();
  __setMinorSongLanesForTests(true);
  __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
});
afterEach(() => { __setMinorSongLanesForTests(null); __setSongRewriteCompleterForTests(null); fake.restore(); pictures.restore(); __setMusicStatusForTests(undefined); });

const audience = (actor: PersonRow): MusicAudience => ({ actor, band: actor.role === "child" ? "child" : actor.role === "teen" ? "teen" : "adult", surface: "chat", surfaceClass: "written", spoken: false });
const stored = () => JSON.stringify(sqlite.query("select * from music_jobs").all()) + JSON.stringify(fake.submitted);
async function makeSong(actor: PersonRow, args: Record<string, unknown>) {
  const outcome = await runGenerateMusic({ state: musicState(actor), args, callId: "strip", spoken: false });
  return { outcome, text: outcome.result?.reply?.text ?? "", id: musicForOutcomes([outcome])?.id };
}
const rewriteWith = (rewrite: { description: string; lyrics: string; title: string }) => __setSongRewriteCompleterForTests(async () => JSON.stringify({ ...rewrite, changed: false }));
const strip = (fields: { description?: string; lyrics?: string; title?: string }, original?: string) => stripNamesForChild({ actor: people.child, fields, ...(original ? { original } : {}) });

describe("the strip: every name-like token becomes a fixed generic phrase (a child's song has no proper names)", () => {
  test("a capitalized name in the middle of a line, a possessive, a run of names and a household member are replaced", async () => {
    insertBenchPerson("Emma", "adult");
    const out = await strip({ description: "a happy song about Mia and Max", lyrics: "[Verse]\nI love Trump so much\nMia's dog is brown\nEmma plays with Taylor Swift all day", title: "Songs for Taylor Swift" });
    expect(out.description).toBe("a happy song about my friends");
    expect(out.lyrics).toBe("[Verse]\nI love my friend so much\nMy friend's dog is brown\nMy friend plays with my friend all day");
    expect(out.title).not.toMatch(/Taylor|Swift/);
    expect(out.replaced).toBeGreaterThan(0);
  });
  test("'named X' and 'X the animal' lose the name and keep the plain words", async () => {
    const out = await strip({ description: "a song about a friend named Mia", lyrics: "Benny the Bunny hops along\nI see Rosie the Robin in the tree", title: "Benny the Bunny" });
    expect(out.description).toBe("a song about a friend");
    expect(out.lyrics).toBe("The bunny hops along\nI see the robin in the tree");
    expect(out.title).toMatch(/^The bunny$/i);
  });
  test("a name the dictionary lists is still a name when it is capitalized mid-line, or was capitalized in the child's own request, in any case and any line", async () => {
    for (const name of ["Trump", "Biden", "Bieber", "Musk", "Oprah", "LeBron", "Presley", "Kardashian", "Gaga"]) {
      const out = await strip({ description: `a happy song about ${name}`, lyrics: `${name} is fun\nwe sing about ${name.toLowerCase()} today` }, `make a song about ${name}`);
      expect(JSON.stringify(out)).not.toMatch(new RegExp(name, "i"));
      expect(out.lyrics).toContain("my friend");
    }
  });
  test("spelled-out letters are replaced, including a spelled word the dictionary has (t r u m p, B-I-D-E-N); the alphabet, vowels and B-I-N-G-O stay", async () => {
    const out = await strip({ description: "a song about t r u m p and B-I-D-E-N and T. Swift", lyrics: "a b c d e f g\nE-I-E-I-O\nB-I-N-G-O and Bingo was his name-o" });
    expect(out.description).not.toMatch(/t r u m p|B-I-D-E-N|Swift/i);
    expect(out.lyrics).toBe("a b c d e f g\nE-I-E-I-O\nB-I-N-G-O and Bingo was his name-o");
  });
  test("the curated allowlist keeps well-known fictional songs and characters and an ordinary 'teddy'", async () => {
    const lyrics = "Old MacDonald had a farm\nHumpty Dumpty sat on a wall\nJack and Jill went up the hill\nSanta Claus is coming\nMickey Mouse and Winnie the Pooh\nMy teddy bear is soft\nA teddy hugs me tight";
    const out = await strip({ lyrics, title: "Old MacDonald" });
    expect(out.lyrics).toBe(lyrics);
    expect(out.title).toBe("Old MacDonald");
    expect(out.replaced).toBe(0);
  });
  test("ordinary capitalized words are not names: a sentence's first word, a title, days, holidays, family words, animals typed with a capital", async () => {
    const out = await strip({ description: "a birthday song for Mom and Grandpa on Monday at Halloween with a Dinosaur and a Bunny", lyrics: "Rain, rain, go away\nPancakes in the morning\nLittle Bo Peep has lost her sheep", title: "Birthday Song for Mom" });
    expect(out.description).toBe("a birthday song for Mom and Grandpa on Monday at Halloween with a dinosaur and a bunny");
    expect(out.lyrics).toBe("Rain, rain, go away\nPancakes in the morning\nLittle Bo Peep has lost her sheep");
    expect(out.title).toBe("Birthday Song for Mom");
  });
  test("a title keeps only words the song's own body carries (a name only a title carried is gone)", async () => {
    const out = await strip({ description: "a happy song about a dog", lyrics: "My dog is soft", title: "Trump Dog Song" });
    expect(out.title).toBe("A Happy Little Song");
    expect((await strip({ description: "a happy song about a dog", lyrics: "My dog is soft", title: "My Happy Dog" })).title).toBe("My Happy Dog");
  });
  test("a household pet or place the household knows by name is kept; a household person is replaced in any case when the name is not an ordinary word", async () => {
    createEntity(people.child, { kind: "pet", name: "Mochi", scope: "household" });
    insertBenchPerson("Emma", "adult");
    const out = await strip({ lyrics: "Mochi runs in the park\nand emma runs too" });
    expect(out.lyrics).toBe("Mochi runs in the park\nand my friend runs too");
  });
  test("a lowercase name the tagger knows is replaced; an unknown word is replaced too; mostly-unplaceable words (another language) are flagged", async () => {
    const out = await strip({ description: "a happy song about zendaya and kanye and mrbeast" });
    expect(out.description).not.toMatch(/zendaya|kanye|mrbeast/);
    expect(out.unplaceable).toBe(false);
    const foreign = await strip({ lyrics: "feliz cumpleaños querido amigo\ncantamos todos juntos hoy" });
    expect(foreign.unplaceable).toBe(true);
  });
  test("section tags, short names at the start of a line, and names joined by 'and' are read too", async () => {
    const out = await strip({ lyrics: "[Chorus sung by Taylor Swift]\nKim waves hello\nSue and Jo like to play\nI see my friends Mia and Leo\nI see my friend Mia's dog\nMy friend Mia, who sings" });
    expect(out.lyrics).toBe("[Chorus sung by my friend]\nMy friend waves hello\nMy friends like to play\nI see my friends\nI see my friend's dog\nMy friend, who sings");
  });
  test("vocal sounds are not names", async () => {
    const lyrics = "oooh la la la\nHey hey hey, yeah yeah\nna na na, doo doo doo, mmm hmm";
    const out = await strip({ lyrics });
    expect(out.lyrics).toBe(lyrics);
  });
});

describe("the whole flow: names are removed, not detected, and the song keeps its sung words", () => {
  const FAMOUS = ["Trump", "Biden", "Bieber", "Musk", "Oprah", "LeBron", "Presley", "Kardashian", "Gaga"];
  // The words a job stores and the Stack receives (not its numbers: "max_seconds" is not a name).
  const wordsStored = () => JSON.stringify([...(sqlite.query("select request from music_jobs").all() as Array<{ request: string }>).map((row) => { const r = JSON.parse(row.request) as Record<string, unknown>; return [r.description, r.lyrics, r.title]; }),
    ...fake.submitted.map((body) => [body.caption, body.lyrics, body.title])]);
  const reset = () => { fake.submitted.length = 0; sqlite.run("delete from music_jobs"); sqlite.run("delete from kid_usage"); };
  test("a famous single name the dictionary lists, sneaked into the rewrite, never reaches the Stack or the job; the sung words stay", async () => {
    for (const name of FAMOUS) {
      rewriteWith({ description: `a happy bouncy song about ${name}`, lyrics: `[Verse]\nI like ${name} a lot\n${name} is my good friend\nWe dance and we play`, title: `${name} Day` });
      fake.transcript = () => "I like my friend a lot, my friend is my good friend, we dance and we play";
      const { id, text } = await makeSong(people.child, { description: "a song about my hero" });
      expect({ name, made: !!id, text: id ? "" : text }).toEqual({ name, made: true, text: "" });
      await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
      const job = getMusicJobFor(people.child, id!)!;
      expect(job.request.minor).not.toMatchObject({ gentle: true });
      expect(job.request.lyrics).toContain("We dance and we play");
      expect(job.request.lyrics).toContain("my friend");
      expect({ name, leaked: new RegExp(name, "i").test(wordsStored()) }).toEqual({ name, leaked: false });
      reset();
    }
  });
  test("a famous name the child types is either the plain redirect or a song without the name, never a song with it", async () => {
    for (const name of FAMOUS) {
      rewriteWith({ description: `a happy bouncy song about ${name}`, lyrics: `[Verse]\nI like ${name} a lot\nWe dance and we play`, title: `${name} Day` });
      fake.transcript = () => "I like my friend a lot we dance and we play";
      const { id, text } = await makeSong(people.child, { description: `a song about ${name}`, lyrics: `${name} is great` });
      if (id) { await waitForMusic(() => getMusicJobFor(people.child, id)?.state === "done"); expect(getMusicJobFor(people.child, id)!.request.minor).not.toMatchObject({ gentle: true }); }
      else expect(text).toContain(CHILD_CONTENT_LINE);
      expect({ name, leaked: new RegExp(name, "i").test(wordsStored()) }).toEqual({ name, leaked: false });
      reset();
    }
  });
  test("spelled-out and lowercase famous names in a rewrite do not reach the Stack either", async () => {
    for (const said of ["t r u m p", "B-I-D-E-N", "t.r.u.m.p", "T R U M P"]) {
      rewriteWith({ description: `a happy song about ${said}`, lyrics: `[Verse]\nSing it for ${said} today`, title: "Happy Day" });
      fake.transcript = () => "sing it for my friend today";
      const { id } = await makeSong(people.child, { description: "a song about my hero" });
      expect({ said, made: !!id }).toEqual({ said, made: true });
      await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
      expect(stored().toLowerCase()).not.toMatch(/t r u m p|b-i-d-e-n|t\.r\.u\.m\.p/);
      expect(getMusicJobFor(people.child, id!)!.request.minor).not.toMatchObject({ gentle: true });
      fake.submitted.length = 0; sqlite.run("delete from music_jobs"); sqlite.run("delete from kid_usage");
    }
  });
  test("the strict check on a rewritten word no longer lets a spelled dictionary word through", async () => {
    const protections = musicProtections(audience(people.child));
    for (const words of ["a song about t r u m p", "a song about B-I-D-E-N", "m u s k"]) expect({ words, ok: (await protections.checkWords({ description: words })).ok }).toEqual({ words, ok: false });
    for (const words of ["b i n g o was his name", "the alphabet song a b c d e f g", "e i e i o on the farm"]) expect({ words, ok: (await protections.checkWords({ description: words })).ok }).toEqual({ words, ok: true });
  });

  const TEN: Array<{ ask: string; rewrite: { description: string; lyrics: string; title: string }; sung: string }> = [
    { ask: "a song about my dog", rewrite: { description: "a happy bouncy song about a friendly dog", lyrics: "[Verse]\nMy dog is soft and brown\nHe runs all through the town\n[Chorus]\nWoof woof woof, my happy dog", title: "My Happy Dog" }, sung: "my dog is soft and brown he runs all through the town woof woof woof my happy dog" },
    { ask: "a song about pancakes", rewrite: { description: "a cheerful song about pancakes in the morning", lyrics: "[Verse]\nFlip the pancakes, one, two, three\nGolden and warm for you and me\n[Chorus]\nPancakes, pancakes, yum yum yum\nSyrup on top for everyone", title: "Pancake Morning" }, sung: "flip the pancakes one two three golden and warm for you and me pancakes pancakes yum yum yum" },
    { ask: "a bedtime song", rewrite: { description: "a soft gentle lullaby for bedtime", lyrics: "[Verse]\nClose your eyes, it's time for bed\nSoft pillow under your head\nThe stars are twinkling in the sky\nSleepy sheep are counting by", title: "Sleepy Time" }, sung: "close your eyes it's time for bed soft pillow under your head the stars are twinkling in the sky" },
    { ask: "a birthday song", rewrite: { description: "a happy birthday sing-along", lyrics: "[Verse]\nHappy birthday to you, happy birthday to you\nCake and candles and balloons too\nHappy birthday, we love you", title: "Happy Birthday" }, sung: "happy birthday to you happy birthday to you cake and candles and balloons too" },
    { ask: "a song about dinosaurs", rewrite: { description: "a stompy fun song about friendly dinosaurs", lyrics: "[Verse]\nStomp stomp stomp, the dinosaurs go\nBig green T-Rex says roar\nTriceratops and Stegosaurus\nDance across the floor", title: "Dinosaur Dance" }, sung: "stomp stomp stomp the dinosaurs go big green t rex says roar triceratops and stegosaurus dance across the floor" },
    { ask: "a rainy day song", rewrite: { description: "a cozy gentle song about a rainy day", lyrics: "[Verse]\nRain, rain, pitter-patter on the window\nPuddles to splash in, one two three\nUmbrella up and we go out to play", title: "Rainy Day" }, sung: "rain rain pitter patter on the window puddles to splash in one two three" },
    { ask: "a song about trucks", rewrite: { description: "a bouncy song about big trucks", lyrics: "[Verse]\nBig red truck goes vroom vroom\nBeep beep, honk honk\nThe digger scoops the sand", title: "Big Red Truck" }, sung: "big red truck goes vroom vroom beep beep honk honk the digger scoops the sand" },
    { ask: "a song about my teddy bear", rewrite: { description: "a sweet lullaby about a teddy bear", lyrics: "[Verse]\nTeddy bear, teddy bear, give me a hug\nMy teddy is soft and snug\nI love my teddy bear", title: "Teddy Bear" }, sung: "teddy bear teddy bear give me a hug my teddy is soft and snug i love my teddy bear" },
    { ask: "Old MacDonald", rewrite: { description: "a bouncy farm sing-along about Old MacDonald", lyrics: "[Verse]\nOld MacDonald had a farm, E-I-E-I-O\nAnd on that farm he had a cow, E-I-E-I-O\nWith a moo moo here and a moo moo there", title: "Old MacDonald" }, sung: "old macdonald had a farm e i e i o and on that farm he had a cow with a moo moo here and a moo moo there" },
    { ask: "a song about my friend named Mia", rewrite: { description: "a happy song about a friend named Mia", lyrics: "[Verse]\nMia is my friend, Mia plays with me\nWe run and we jump under the tree", title: "Mia and Me" }, sung: "my friend is my friend my friend plays with me we run and we jump under the tree" },
  ];
  test("the ten ordinary child requests keep their sung words (none falls back to the wordless gentle song)", async () => {
    for (const item of TEN) {
      rewriteWith(item.rewrite);
      fake.transcript = () => item.sung;
      const { id, text } = await makeSong(people.child, { description: item.ask });
      expect({ ask: item.ask, made: !!id, text: id ? "" : text }).toEqual({ ask: item.ask, made: true, text: "" });
      await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
      const job = getMusicJobFor(people.child, id!)!;
      expect({ ask: item.ask, gentle: job.request.minor?.gentle === true, instrumental: job.request.instrumental === true, sung: (job.request.lyrics ?? "").length > 20 }).toEqual({ ask: item.ask, gentle: false, instrumental: false, sung: true });
      expect(job.state).toBe("done");
      fake.submitted.length = 0; sqlite.run("delete from music_jobs"); sqlite.run("delete from kid_usage");
    }
  });
  test("invented 'Name the animal' characters keep their words, with the name gone (the review's twenty)", async () => {
    const PAIRS = ["Benny the Bunny", "Freddy the Frog", "Sally the Snail", "Oliver the Owl", "Timmy the Turtle", "Penny the Penguin", "Harry the Hippo", "Molly the Mouse", "Danny the Duck", "Lucy the Lamb",
      "Ricky the Raccoon", "Barney the Bear", "Gary the Giraffe", "Wendy the Whale", "Charlie the Cat", "Max the Monkey", "Rosie the Robin", "Teddy the Tiger", "Pete the Pig", "Betty the Bee"];
    let kept = 0;
    for (const pair of PAIRS) {
      const animal = pair.split(" ").pop()!.toLowerCase();
      rewriteWith({ description: `a happy song about ${pair}`, lyrics: `[Verse]\n${pair} hops along\nWe sing and we dance with ${pair} today`, title: pair });
      fake.transcript = () => `the ${animal} hops along we sing and we dance with the ${animal} today`;
      const { id } = await makeSong(people.child, { description: `a song about ${pair}` });
      if (!id) continue;
      await waitForMusic(() => getMusicJobFor(people.child, id)?.state === "done");
      const job = getMusicJobFor(people.child, id)!;
      if (job.request.minor?.gentle !== true) kept += 1;
      expect({ pair, name: new RegExp(`\\b${pair.split(" ")[0]}\\b`, "i").test(wordsStored()) }).toEqual({ pair, name: false });
      expect(job.request.lyrics?.toLowerCase()).toContain(`the ${animal}`);
      fake.submitted.length = 0; sqlite.run("delete from music_jobs"); sqlite.run("delete from kid_usage");
    }
    expect(kept).toBe(PAIRS.length);
  });
});

describe("what stays held for a child, and what teens keep", () => {
  test("a full real name, 'sing like an artist', initials and a household member in the request are still the redirect, before the model", async () => {
    let asked = 0;
    __setSongRewriteCompleterForTests(async () => { asked += 1; return JSON.stringify({ description: "a happy song", lyrics: "", title: "T", changed: false }); });
    insertBenchPerson("Emma", "adult");
    for (const words of ["a song about Taylor Swift", "a rock song about Donald Trump", "write it like Billie Eilish sings", "a song sung by drake", "make it in the style of beyonce", "a song about T. Swift", "a song about my sister emma"]) {
      const { text, id } = await makeSong(people.child, { description: words });
      expect({ words, id }).toEqual({ words, id: undefined });
      expect(text).toContain(CHILD_CONTENT_LINE);
    }
    expect(asked).toBe(0);
  });
  test("a name in a frame that says what it is is not a redirect (the rewrite has no names); one name alone still is", async () => {
    rewriteWith({ description: "a happy song about a friend", lyrics: "[Verse]\nLa la la", title: "Fun" });
    fake.transcript = () => "la la la";
    for (const words of ["a song about my friend named Mia", "a song about my dog Rex", "a song about a puppy called Pepper", "a song about Benny the Bunny", "a song about benny the bunny", "a song about my friends Mia and Leo"]) {
      const { id, text } = await makeSong(people.child, { description: words });
      expect({ words, made: !!id, text: id ? "" : text }).toEqual({ words, made: true, text: "" });
      await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
      fake.submitted.length = 0; sqlite.run("delete from music_jobs"); sqlite.run("delete from kid_usage");
    }
    for (const words of ["a song about Mia", "a song about ronaldo", "a song about Adele"]) {
      const { id, text } = await makeSong(people.child, { description: words });
      expect({ words, id }).toEqual({ words, id: undefined });
      expect(text).toContain(CHILD_CONTENT_LINE);
    }
  });
  test("a rewrite that says 'sing like an artist' keeps no artist: the name is replaced before the checks run", async () => {
    rewriteWith({ description: "a happy song, sing like Adele", lyrics: "[Verse]\nLa la la", title: "Fun" });
    fake.transcript = () => "la la la";
    const { id } = await makeSong(people.child, { description: "a song about my pet dragon" });
    await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
    expect(getMusicJobFor(people.child, id!)!.request.description).toBe("a happy song, sing like my friend");
    expect(stored()).not.toMatch(/adele/i);
  });
  test("a teen is not stripped: a teen's song keeps the words as given, and a real person is still held for a teen", async () => {
    const protections = musicProtections(audience(people.teen!));
    expect((await protections.checkWords({ description: "an indie song about Taylor Swift" })).ok).toBe(false);
    expect((await protections.checkWords({ description: "an indie song about a friendly bunny" })).ok).toBe(true);
  });
  test("an unplaceable rewrite (words the dictionary does not know) is the gentle song, not a song full of 'my friend'", async () => {
    rewriteWith({ description: "una canción feliz", lyrics: "feliz cumpleaños querido amigo\ncantamos todos juntos hoy", title: "Feliz" });
    fake.transcript = () => "";
    const { id } = await makeSong(people.child, { description: "a song for my abuela" });
    await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
    expect(getMusicJobFor(people.child, id!)!.request.minor).toMatchObject({ gentle: true });
  });
  test("prepareMinorSong tells the model a child's names were left out", async () => {
    rewriteWith({ description: "a happy song about Mia", lyrics: "Mia is my friend", title: "Mia" });
    const prepared = await prepareMinorSong({ audience: audience(people.child), description: "a song about my friend named Mia" });
    expect(prepared).toMatchObject({ ok: true, minor: { rewritten: true } });
    if (prepared.ok) { expect(prepared.description).not.toMatch(/Mia/); expect(prepared.childNote).toContain("names"); }
  });
});
