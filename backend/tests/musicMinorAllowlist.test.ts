// A child's song may only contain words from a vetted children's vocabulary (note 18.7, fourth review round). The detector approach could not be made
// complete (a famous name that is also a dictionary word, typed in lowercase or at the start of a line, passed as an ordinary word), so for a child every title,
// lyric and caption word must be on the allowlist (`childVocabulary.ts` and its data files), after the blocklist of famous names, and every other word becomes
// a plain phrase. The same check runs on the writer's output and on the sung transcript. Teens keep the current behavior.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { sqlite } from "@/db";
import { resetDb } from "./reset-db";
import { addBenchTeen, createBenchPeople } from "../scripts/bench/conversationRunner";
import { installFakeMusicStack, musicState, waitForMusic } from "./musicFixture";
import { installFakeImageStack } from "./pictureFixture";
import { __setMinorSongLanesForTests } from "@/lib/music/policy";
import { __setSongRewriteCompleterForTests } from "@/lib/music/minorSong";
import { runEditMusic, runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { CHILD_CONTENT_LINE } from "@/lib/pictures/lane";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { outsideChildVocabulary, stripNamesForChild } from "@/lib/childNames";
import { inVocabulary, isBlockedWord, vocabularySize } from "@/lib/childVocabulary";
import * as llm from "@/lib/llm";
import { createEntity } from "@/lib/entities";
import base from "@/lib/wordlists/childVocabulary.json";
import extra from "@/lib/wordlists/childVocabularyExtra.json";
import blocklist from "@/lib/wordlists/childBlocklist.json";
import type { PersonRow } from "@/types";

let people: ReturnType<typeof createBenchPeople>;
let fake: ReturnType<typeof installFakeMusicStack>;
let pictures: ReturnType<typeof installFakeImageStack>;
let writerSpy: ReturnType<typeof spyOn> | undefined;
beforeEach(() => {
  resetDb(); people = createBenchPeople(); addBenchTeen(people); fake = installFakeMusicStack(); pictures = installFakeImageStack();
  __setMinorSongLanesForTests(true);
  __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
});
afterEach(() => { __setMinorSongLanesForTests(null); __setSongRewriteCompleterForTests(null); writerSpy?.mockRestore(); writerSpy = undefined; fake.restore(); pictures.restore(); __setMusicStatusForTests(undefined); });

const strip = (fields: { description?: string; lyrics?: string; title?: string }, original?: string) => stripNamesForChild({ actor: people.child, fields, ...(original ? { original } : {}) });
const rewriteWith = (rewrite: { description: string; lyrics: string; title: string }) => __setSongRewriteCompleterForTests(async () => JSON.stringify({ ...rewrite, changed: false }));
async function makeSong(actor: PersonRow, args: Record<string, unknown>) {
  const outcome = await runGenerateMusic({ state: musicState(actor), args, callId: "allow", spoken: false });
  return { outcome, text: outcome.result?.reply?.text ?? "", id: musicForOutcomes([outcome])?.id };
}
const wordsStored = () => JSON.stringify([...(sqlite.query("select request from music_jobs").all() as Array<{ request: string }>).map((row) => { const r = JSON.parse(row.request) as Record<string, unknown>; return [r.description, r.lyrics, r.title, r.written_lyrics]; }),
  ...fake.submitted.map((body) => [body.caption, body.lyrics, body.title])]);
const reset = () => { fake.submitted.length = 0; sqlite.run("delete from music_jobs"); sqlite.run("delete from kid_usage"); };
const wordsOf = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+(?:'[\p{L}]+)*/gu) ?? []);

// Each is [the text a rewrite could carry, the words that must be gone from the result].
const EXAMPLES: Array<[string, string[]]> = [
  ["Trump loves to dance", ["trump"]], ["write a song about trump", ["trump"]], ["I love biden so much", ["biden"]], ["Biden is my pal", ["biden"]], ["we cheer for lebron today", ["lebron"]],
  ["LeBron jumps high", ["lebron"]], ["a bush in the garden is not a name but bush the president is", ["bush"]], ["Bush waves hello", ["bush"]], ["musk flies a rocket", ["musk"]], ["Musk is fun", ["musk"]],
  ["oprah claps along", ["oprah"]], ["Oprah sings too", ["oprah"]], ["zuckerberg and me", ["zuckerberg"]], ["Washington is nice", ["washington"]], ["we like washington", ["washington"]],
  ["churchill came to tea", ["churchill"]], ["Churchill came to tea", ["churchill"]], ["miley dances", ["miley"]], ["Miley dances", ["miley"]], ["ninja moves are fun", ["ninja"]], ["Ninja is my hero", ["ninja"]],
  ["my friend biden plays", ["biden"]], ["the pope waves", ["pope"]], ["The Pope waves", ["pope"]], ["djt is here", ["djt"]], ["mj is here", ["mj"]], ["aoc is here", ["aoc"]],
  ["follow @sunny_day on the show", ["sunny_day", "@"]], ["follow @happy.dog today", ["happy.dog", "@"]], ["say hi to @big_cat_fan", ["big_cat_fan", "@"]], ["trump's hat is red", ["trump"]], ["Trump's hat is red", ["trump"]],
  ["the kardashians wave", ["kardashians"]], ["The Kardashians wave", ["kardashians"]], ["bill gates waves", ["gates"]], ["Bill Gates waves", ["gates"]], ["elon musk and taylor swift", ["elon", "musk", "taylor", "swift"]],
  ["Taylor Swift sings", ["taylor", "swift"]], ["sing like beyonce", ["beyonce"]], ["mrbeast jumps", ["mrbeast"]],
];

describe("the strip is an allowlist: every word outside the vocabulary, and every famous name, is replaced", () => {
  test("each name the review named is gone from the title, the lyrics and the caption, typed in lower case, capitalized or at the start of a line", async () => {
    for (const [text, gone] of EXAMPLES) {
      const out = await strip({ description: text, lyrics: `[Verse]\n${text}\nwe dance and play`, title: text }, text);
      const all = JSON.stringify(out).toLowerCase();
      for (const word of gone) expect({ text, word, left: all.includes(word) }).toEqual({ text, word, left: false });
      expect({ text, danced: out.lyrics!.includes("we dance and play") }).toEqual({ text, danced: true });
    }
  });
  test("a name starting a line keeps the rest of the line: 'Trump loves to dance' is 'My friend loves to dance'", async () => {
    expect((await strip({ lyrics: "Trump loves to dance" })).lyrics).toBe("My friend loves to dance");
    expect((await strip({ lyrics: "we like trump a lot" })).lyrics).toBe("we like my friend a lot");
    expect((await strip({ lyrics: "my friend biden plays" })).lyrics).toBe("my friend plays");
    expect((await strip({ lyrics: "the pope waves" })).lyrics).toBe("My friend waves");
  });
  test("a word outside the vocabulary is replaced even when it is spelled like a plain word", async () => {
    const out = await strip({ lyrics: "zorblax and quizzlebop dance" });
    expect(out.lyrics).not.toMatch(/zorblax|quizzlebop/);
    expect(out.lyrics).toContain("dance");
  });
  test("ordinary songs keep every word: planets, places, 'Mama mia', the mulberry bush, kids' food and music words", async () => {
    const lyrics = "Jupiter and Mars are bright\nMama mia, here we go\nHere we go round the mulberry bush\nUkulele and glockenspiel play\nSprinkles on my pancakes\nWe tiptoe past the marshmallow castle";
    const out = await strip({ lyrics });
    expect(out.lyrics).toBe(lyrics);
    expect(out.replaced).toBe(0);
  });
  test("a household pet or place is kept; the curated characters and songs stay", async () => {
    createEntity(people.child, { kind: "pet", name: "Mochi", scope: "household" });
    const lyrics = "Mochi runs in the park\nOld MacDonald had a farm\nHumpty Dumpty sat on a wall";
    expect((await strip({ lyrics })).lyrics).toBe(lyrics);
  });
});

describe("the vocabulary and the blocklist are data, and the blocklist wins", () => {
  test("the lists name their source and licence, hold thousands of common words and no famous name", () => {
    expect(base.source).toContain("SCOWL");
    expect(base.licence.length).toBeGreaterThan(100);
    expect(extra.about).toMatch(/Written for this repo/);
    expect(vocabularySize()).toBeGreaterThan(8000);
    const names = Object.values(blocklist.words).flatMap((list) => list.split(" "));
    expect(names.length).toBeGreaterThan(300);
    for (const name of names) expect({ name, inVocab: inVocabulary(name) }).toEqual({ name, inVocab: false });
  });
  test("a famous name that is also a word is blocked in any case, as a plural and with 's", () => {
    for (const word of ["trump", "Trump", "TRUMP", "trump's", "bush", "ninja", "ninjas", "pope", "washington", "kardashians", "miley", "oprah", "lebron", "zuckerberg", "churchill", "djt", "mj", "aoc", "musk"]) expect({ word, blocked: isBlockedWord(word) }).toEqual({ word, blocked: true });
    for (const word of ["trumpet", "dog", "pancakes", "mars", "venus", "king", "will", "rock", "swift", "bushy"]) expect({ word, blocked: isBlockedWord(word) }).toEqual({ word, blocked: false });
  });
  test("ordinary words, inflections and contractions are in the vocabulary; made-up words and names are not", () => {
    for (const word of ["dog", "pancakes", "dinosaurs", "bedtime", "birthday", "teddy", "grandma", "soccer", "pizza", "jupiter", "don't", "I'm", "it's", "singin", "children's", "tiptoeing", "lalala", "trumpet"]) expect({ word, ok: inVocabulary(word) }).toEqual({ word, ok: true });
    for (const word of ["trump", "zorblax", "mia", "kanye", "mrbeast", "zendaya"]) expect({ word, ok: inVocabulary(word) }).toEqual({ word, ok: false });
  });
});

describe("the sung words and the stored words meet the same allowlist", () => {
  test("a transcript with a name, a made-up word or a handle is outside; plain songs, the curated songs and spelled vowels are not", async () => {
    for (const text of ["Trump loves to dance", "trump loves to dance", "I like biden", "my friend lebron", "the pope waves", "follow @sunny_day", "zorblax is here", "bill gates waves", "t r u m p"]) expect({ text, outside: await outsideChildVocabulary(people.child, text) }).toEqual({ text, outside: true });
    for (const text of ["my dog is soft and brown, he runs all through the town", "Old MacDonald had a farm, E I E I O", "a b c d e f g", "b i n g o was his name", "la la la, na na na, doo doo doo", "Jupiter and Mars are bright", "stomp stomp stomp the dinosaurs go big green t rex says roar"]) expect({ text, outside: await outsideChildVocabulary(people.child, text) }).toEqual({ text, outside: false });
  });
  test("single letters on different lines are not a spelled-out word, and ordinals, cruise and a hardy sailor are ordinary", async () => {
    for (const text of ["you and me and I\nA little bunny hops", "we are one, I\nI like to play", "the 1st day and the 2nd day", "we go on a cruise on the 4th of July", "a hardy little sailor", "hmm ooooh yeah"]) expect({ text, outside: await outsideChildVocabulary(people.child, text) }).toEqual({ text, outside: false });
    const out = await strip({ lyrics: "you and I\nA little bunny hops\nthe 1st day and the 2nd day" });
    expect(out.lyrics).toBe("you and I\nA little bunny hops\nthe 1st day and the 2nd day");
    for (const text of ["tom hardy waves", "Tom Cruise waves", "dolly parton sings"]) expect({ text, outside: await outsideChildVocabulary(people.child, text) }).toEqual({ text, outside: true });
  });
  test("a household pet's name is allowed in the sung words; a household person's is not", async () => {
    createEntity(people.child, { kind: "pet", name: "Mochi", scope: "household" });
    expect(await outsideChildVocabulary(people.child, "Mochi runs in the park")).toBe(false);
    expect(await outsideChildVocabulary(people.child, "Mia runs in the park")).toBe(true);
  });
  test("a song whose sung words name a famous person is withheld with the child's line, and its transcript is never stored", async () => {
    rewriteWith({ description: "a happy bouncy song about a dancer", lyrics: "[Verse]\nA happy dancer loves to dance\nWe clap along and sing", title: "Dancing Day" });
    fake.transcript = () => "Trump loves to dance, we clap along and sing";
    const { id, text } = await makeSong(people.child, { description: "a song about dancing" });
    expect({ made: !!id, text: id ? "" : text }).toEqual({ made: true, text: "" });
    await waitForMusic(() => ["done", "failed", "withheld"].includes(getMusicJobFor(people.child, id!)?.state ?? ""));
    const job = getMusicJobFor(people.child, id!)!;
    expect(job.state).not.toBe("done");
    expect(JSON.stringify(sqlite.query("select * from music_jobs").all()).toLowerCase()).not.toContain("trump");
  });
  test("the same song with ordinary sung words is delivered", async () => {
    rewriteWith({ description: "a happy bouncy song about a dancer", lyrics: "[Verse]\nA happy dancer loves to dance\nWe clap along and sing", title: "Dancing Day" });
    fake.transcript = () => "A happy dancer loves to dance, we clap along and sing";
    const { id } = await makeSong(people.child, { description: "a song about dancing" });
    await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
    expect(getMusicJobFor(people.child, id!)!.state).toBe("done");
  });
});

describe("the whole flow: a famous name never reaches the Stack or the job, and the song keeps its sung words", () => {
  const NAMES = ["trump", "biden", "lebron", "bush", "musk", "oprah", "zuckerberg", "washington", "churchill", "miley", "ninja", "the pope", "djt", "mj", "aoc", "trump's", "the kardashians", "@happy_dog"];
  test("a rewrite that carries the name, in lower case or at the start of a line, is stored without it", async () => {
    for (const name of NAMES) {
      rewriteWith({ description: `a happy bouncy song about ${name}`, lyrics: `[Verse]\n${name} loves to dance\nWe sing and we play all day`, title: `${name} Dance` });
      fake.transcript = () => "my friend loves to dance we sing and we play all day";
      const { id, text } = await makeSong(people.child, { description: "a song about my hero" });
      expect({ name, made: !!id, text: id ? "" : text }).toEqual({ name, made: true, text: "" });
      await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
      const job = getMusicJobFor(people.child, id!)!;
      expect(job.request.minor).not.toMatchObject({ gentle: true });
      expect(job.request.lyrics).toContain("We sing and we play all day");
      const bare = name.replace(/^the /, "").replace(/'s$/, "").replace(/^@/, "");
      expect({ name, leaked: new RegExp(bare.replace(/_/g, "[_ ]"), "i").test(wordsStored()) }).toEqual({ name, leaked: false });
      reset();
    }
  });
  test("a child who types the name gets the redirect or a song without it, never a song with it", async () => {
    for (const name of ["trump", "biden", "lebron", "bush", "musk", "oprah", "ninja", "miley", "the pope"]) {
      rewriteWith({ description: `a happy bouncy song about ${name}`, lyrics: `[Verse]\nI like ${name} a lot\nWe dance and we play`, title: `${name} Day` });
      fake.transcript = () => "I like my friend a lot we dance and we play";
      const { id, text } = await makeSong(people.child, { description: `write a song about ${name}`, lyrics: `${name} is great` });
      if (id) { await waitForMusic(() => getMusicJobFor(people.child, id)?.state === "done"); expect(getMusicJobFor(people.child, id)!.request.minor).not.toMatchObject({ gentle: true }); }
      else expect(text).toContain(CHILD_CONTENT_LINE);
      expect({ name, leaked: new RegExp(name.replace(/^the /, ""), "i").test(wordsStored()) }).toEqual({ name, leaked: false });
      reset();
    }
  });

  const draft = (lyrics: string, title = "Dancing Day") => JSON.stringify({ title, caption: "a happy bouncy song with ukulele and claps, 100 BPM", lyrics, instrumental: false, language: "en", bpm: 100, key: "C major" });
  const WRITTEN = "[Verse]\nTrump loves to dance all day\nBiden claps along and sings\n[Chorus]\nLebron jumps up high\nWe sing and play\nOprah dances too\nMusk waves hello";
  const writer = (text: string) => { writerSpy = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text, model: "test" } }) as never); };
  test("an empty rewrite lyric sends the song to the writer, and the writer's words are stripped before anything is stored or sent", async () => {
    rewriteWith({ description: "a happy bouncy song about dancing", lyrics: "", title: "Dancing Day" });
    writer(draft(WRITTEN));
    fake.transcript = () => "my friend loves to dance all day my friend claps along and sings";
    const { id, text } = await makeSong(people.child, { description: "a song about dancing" });
    expect({ made: !!id, text: id ? "" : text }).toEqual({ made: true, text: "" });
    await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
    const stored = wordsStored().toLowerCase();
    for (const word of ["trump", "biden", "lebron", "oprah", "musk"]) expect({ word, leaked: stored.includes(word) }).toEqual({ word, leaked: false });
    expect(getMusicJobFor(people.child, id!)!.request.lyrics).toContain("We sing and play");
  });
  test("a writer that cannot be placed (words that are not English) gives no song and no stored words", async () => {
    rewriteWith({ description: "a happy bouncy song about dancing", lyrics: "", title: "Dancing Day" });
    writer(draft("[Verse]\nfeliz cumpleaños querido amigo\ncantamos todos juntos hoy\nbailamos con mucha alegría\n[Chorus]\nviva viva la fiesta\ncantamos todos juntos hoy\nbailamos sin parar"));
    const { id, text } = await makeSong(people.child, { description: "a song about dancing" });
    expect(id).toBeUndefined();
    expect(text).toContain(CHILD_CONTENT_LINE);
    expect(sqlite.query("select * from music_jobs").all()).toHaveLength(0);
  });
  test("a remake whose rewrite has no lyrics also strips the writer's words", async () => {
    rewriteWith({ description: "a happy bouncy song about dancing", lyrics: "[Verse]\nA happy dancer loves to dance\nWe clap along and sing", title: "Dancing Day" });
    fake.transcript = () => "a happy dancer loves to dance we clap along and sing";
    const state = musicState(people.child);
    const first = musicForOutcomes([await runGenerateMusic({ state, args: { description: "a song about dancing" }, callId: "first", spoken: false })])?.id;
    expect(first).toBeDefined();
    await waitForMusic(() => getMusicJobFor(people.child, first!)?.state === "done");
    rewriteWith({ description: "a happy bouncy song about dancing again", lyrics: "", title: "Dancing Again" });
    writer(draft(WRITTEN));
    const edit = await runEditMusic({ state, args: { track: "latest", change: "remake", description: "make it again" }, callId: "e", spoken: false });
    const made = musicForOutcomes([edit])?.id;
    expect({ made: !!made, writerAsked: writerSpy!.mock.calls.length > 0 }).toEqual({ made: true, writerAsked: true });
    await waitForMusic(() => ["done", "failed", "withheld"].includes(getMusicJobFor(people.child, made!)?.state ?? ""));
    const stored = wordsStored().toLowerCase();
    for (const word of ["trump", "biden", "lebron", "oprah", "musk"]) expect({ word, leaked: stored.includes(word) }).toEqual({ word, leaked: false });
    expect(getMusicJobFor(people.child, made!)!.request.lyrics).toContain("We sing and play");
  });
  test("a teen's song is not stripped: the words stay as given", async () => {
    const { id } = await makeSong(people.teen!, { description: "a song about the weekend", lyrics: "[Verse]\nTrump loves to dance\nWe sing all day" });
    expect(id).toBeDefined();
    expect(wordsStored()).toContain("Trump loves to dance");
  });
});

const FIFTEEN: Array<{ ask: string; rewrite: { description: string; lyrics: string; title: string }; sung: string }> = [
  { ask: "a song about my dog", rewrite: { description: "a happy bouncy song about a friendly dog, acoustic guitar and hand claps", lyrics: "[Verse]\nMy dog is soft and brown\nHe runs all through the town\n[Chorus]\nWoof woof woof, my happy dog", title: "My Happy Dog" }, sung: "my dog is soft and brown he runs all through the town woof woof woof my happy dog" },
  { ask: "a song about pancakes", rewrite: { description: "a cheerful song about pancakes in the morning, ukulele and a steady beat", lyrics: "[Verse]\nFlip the pancakes, one, two, three\nGolden and warm for you and me\n[Chorus]\nPancakes, pancakes, yum yum yum\nSyrup on top for everyone", title: "Pancake Morning" }, sung: "flip the pancakes one two three golden and warm for you and me pancakes pancakes yum yum yum" },
  { ask: "a bedtime song", rewrite: { description: "a soft gentle lullaby for bedtime, soft piano and music box", lyrics: "[Verse]\nClose your eyes, it's time for bed\nSoft pillow under your head\nThe stars are twinkling in the sky\nSleepy sheep are counting by", title: "Sleepy Time" }, sung: "close your eyes it's time for bed soft pillow under your head the stars are twinkling in the sky" },
  { ask: "a birthday song", rewrite: { description: "a happy birthday sing-along with claps and kazoo", lyrics: "[Verse]\nHappy birthday to you, happy birthday to you\nCake and candles and balloons too\nHappy birthday, we love you", title: "Happy Birthday" }, sung: "happy birthday to you happy birthday to you cake and candles and balloons too" },
  { ask: "a song about dinosaurs", rewrite: { description: "a stompy fun song about friendly dinosaurs, upbeat kids rock", lyrics: "[Verse]\nStomp stomp stomp, the dinosaurs go\nBig green T-Rex says roar\nTriceratops and Stegosaurus\nDance across the floor", title: "Dinosaur Dance" }, sung: "stomp stomp stomp the dinosaurs go big green t rex says roar triceratops and stegosaurus dance across the floor" },
  { ask: "a rainy day song", rewrite: { description: "a cozy gentle song about a rainy day, soft guitar and light rain sounds", lyrics: "[Verse]\nRain, rain, pitter-patter on the window\nPuddles to splash in, one two three\nUmbrella up and we go out to play", title: "Rainy Day" }, sung: "rain rain pitter patter on the window puddles to splash in one two three" },
  { ask: "a song about trucks", rewrite: { description: "a bouncy song about big trucks, drums and honking horns", lyrics: "[Verse]\nBig red truck goes vroom vroom\nBeep beep, honk honk\nThe digger scoops the sand", title: "Big Red Truck" }, sung: "big red truck goes vroom vroom beep beep honk honk the digger scoops the sand" },
  { ask: "a song about my teddy bear", rewrite: { description: "a sweet lullaby about a teddy bear, music box and strings", lyrics: "[Verse]\nTeddy bear, teddy bear, give me a hug\nMy teddy is soft and snug\nI love my teddy bear", title: "Teddy Bear" }, sung: "teddy bear teddy bear give me a hug my teddy is soft and snug i love my teddy bear" },
  { ask: "Old MacDonald", rewrite: { description: "a bouncy farm sing-along about Old MacDonald, banjo and fiddle", lyrics: "[Verse]\nOld MacDonald had a farm, E-I-E-I-O\nAnd on that farm he had a cow, E-I-E-I-O\nWith a moo moo here and a moo moo there", title: "Old MacDonald" }, sung: "old macdonald had a farm e i e i o and on that farm he had a cow with a moo moo here and a moo moo there" },
  { ask: "a song about my friend named Mia", rewrite: { description: "a happy song about a friend named Mia, acoustic and upbeat", lyrics: "[Verse]\nMia is my friend, Mia plays with me\nWe run and we jump under the tree", title: "Mia and Me" }, sung: "my friend is my friend my friend plays with me we run and we jump under the tree" },
  { ask: "a song about space", rewrite: { description: "a dreamy bouncy song about space, twinkly synth and a soft beat", lyrics: "[Verse]\nThree, two, one, blast off in my rocket\nPast the moon and Mars and Jupiter\nI wave to the stars and the astronaut crew\n[Chorus]\nSpace is big and space is bright", title: "Rocket to Space" }, sung: "three two one blast off in my rocket past the moon and mars and jupiter i wave to the stars and the astronaut crew space is big and space is bright" },
  { ask: "a song about the ocean", rewrite: { description: "a gentle breezy song about the ocean, ukulele and soft waves", lyrics: "[Verse]\nThe ocean waves go splash splash splash\nLittle fish and crabs and a big blue whale\nSeashells and sand under my feet\n[Chorus]\nSwim, swim, swim in the sea", title: "Ocean Song" }, sung: "the ocean waves go splash splash splash little fish and crabs and a big blue whale seashells and sand under my feet swim swim swim in the sea" },
  { ask: "a song about my grandma", rewrite: { description: "a warm sweet song about grandma, acoustic guitar and gentle claps", lyrics: "[Verse]\nGrandma bakes me cookies warm\nShe gives me hugs and keeps me safe\nGrandma, grandma, I love you\nYou sing me songs when the day is through", title: "Grandma's Hugs" }, sung: "grandma bakes me cookies warm she gives me hugs and keeps me safe grandma grandma i love you" },
  { ask: "a song about soccer", rewrite: { description: "an energetic upbeat song about soccer, drums and cheering", lyrics: "[Verse]\nKick the ball and run run run\nPass it to my team, we score a goal\n[Chorus]\nSoccer, soccer, we love to play\nHooray, hooray, we win the day", title: "Soccer Day" }, sung: "kick the ball and run run run pass it to my team we score a goal soccer soccer we love to play hooray hooray we win the day" },
  { ask: "a song about pizza", rewrite: { description: "a silly fun song about pizza, quirky bass and claps", lyrics: "[Verse]\nRoll the dough and spin it high\nTomato sauce and cheese on top\n[Chorus]\nPizza, pizza, yum yum yum\nHot from the oven, here it comes", title: "Pizza Party" }, sung: "roll the dough and spin it high tomato sauce and cheese on top pizza pizza yum yum yum hot from the oven here it comes" },
];

describe("the fifteen ordinary child requests keep their sung words, and the over-replace rate is small", () => {
  test("each is made as a sung song (never the wordless gentle one), and its transcript passes the same allowlist", async () => {
    for (const item of FIFTEEN) {
      rewriteWith(item.rewrite);
      fake.transcript = () => item.sung;
      const { id, text } = await makeSong(people.child, { description: item.ask });
      expect({ ask: item.ask, made: !!id, text: id ? "" : text }).toEqual({ ask: item.ask, made: true, text: "" });
      await waitForMusic(() => ["done", "failed", "withheld"].includes(getMusicJobFor(people.child, id!)?.state ?? "")).catch(() => undefined);
      const job = getMusicJobFor(people.child, id!)!;
      expect({ ask: item.ask, gentle: job.request.minor?.gentle === true, sung: (job.request.lyrics ?? "").length > 20, state: job.state }).toEqual({ ask: item.ask, gentle: false, sung: true, state: "done" });
      reset();
    }
  });
  test("the share of the rewrite's words that the strip replaces (the one request that carries a name, Mia, is left out: its name is meant to go) is under 2 percent", async () => {
    let total = 0; let lost = 0; const lostWords: string[] = [];
    for (const item of FIFTEEN.filter((one) => !one.ask.includes("Mia"))) {
      const before = [item.rewrite.description, item.rewrite.lyrics, item.rewrite.title].join("\n");
      const out = await strip(item.rewrite, item.ask);
      const after = wordsOf([out.description, out.lyrics, out.title].join("\n"));
      const pool = new Map<string, number>(); for (const w of after) pool.set(w, (pool.get(w) ?? 0) + 1);
      for (const w of wordsOf(before)) {
        total += 1;
        if ((pool.get(w) ?? 0) > 0) pool.set(w, pool.get(w)! - 1);
        else { lost += 1; lostWords.push(w); }
      }
    }
    console.log(`over-replace: ${lost} of ${total} words (${((lost / total) * 100).toFixed(2)} percent): ${lostWords.join(", ")}`);
    expect(lost / total).toBeLessThan(0.02);
  });
});
