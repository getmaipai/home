// Note 18.7, fifth review round. A child's vocabulary holds no adult word (the filter door passed about 48 of them), a famous name is found in any order and in
// its plain-word forms ("Ice Cube", "Mr Bean"), and the nursery rhymes a child asks for keep their sung words. Every example the review named is here.
// This file spells out no adult word: "the flagged words" are read from the filters' own data files and the committed adult-word list, and every test loops over them.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sqlite } from "@/db";
import { resetDb } from "./reset-db";
import { addBenchTeen, createBenchPeople } from "../scripts/bench/conversationRunner";
import { installFakeMusicStack, musicState, waitForMusic } from "./musicFixture";
import { installFakeImageStack } from "./pictureFixture";
import { __setMinorSongLanesForTests } from "@/lib/music/policy";
import { __setSongRewriteCompleterForTests } from "@/lib/music/minorSong";
import { runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { CHILD_CONTENT_LINE, childPromptClass } from "@/lib/pictures/lane";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { checkSungWords } from "@/lib/music/sungCheck";
import { outsideChildVocabulary, stripNamesForChild, titleFromBody } from "@/lib/childNames";
import { blockedPhraseSpans, inVocabulary, isAdultWord, vocabularyWords } from "@/lib/childVocabulary";
import { checkRequest } from "@/lib/filter/door";
import { checkAll, contentPolicyFor } from "@/lib/contentPolicy";
import { evaluateSafety } from "@/lib/safety";
import { refusePrompt } from "@/lib/pictures/policy";
import adult from "@/lib/wordlists/childAdultWords.json";
import lanes from "@/lib/contentPolicy/data/lanes.v1.json";
import floors from "@/lib/contentPolicy/data/floors.v1.json";
import terms from "@/lib/contentPolicy/data/terms.v1.json";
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

const strip = (fields: { description?: string; lyrics?: string; title?: string }, original?: string) => stripNamesForChild({ actor: people.child, fields, ...(original ? { original } : {}) });
const outside = (text: string) => outsideChildVocabulary(people.child, text);
const wordsOf = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+(?:'[\p{L}]+)*/gu) ?? []);

// ---------------------------------------------------------------- 1. no flagged word in the vocabulary

/** The single words the filters' own data files flag for a child, and the committed adult-word list (every category): "the flagged words". */
function flaggedWords(): string[] {
  const fromData = [...lanes.CHILD_UNSAFE_TERMS, ...floors.SEXUAL_WORDS, ...terms.terms.map((entry) => entry.term)].filter((term) => wordsOf(term).length === 1);
  const fromList = [...Object.values(adult.words), adult.heldByBandFilters].flatMap((list) => list.split(/\s+/));
  return [...new Set([...fromData, ...fromList].map((word) => word.toLowerCase()).filter((word) => /^\p{L}+$/u.test(word)))];
}
/** A spread of the flagged words from every category, for the tests that run a whole song (one song each). */
const sample = (count: number): string[] => { const all = flaggedWords(); const step = Math.max(1, Math.floor(all.length / count)); return all.filter((_, i) => i % step === 0).slice(0, count); };

describe("the vocabulary holds no flagged word", () => {
  test("the committed adult-word list and the filters' data files together name hundreds of words, in every category", () => {
    expect(flaggedWords().length).toBeGreaterThan(450);
    for (const category of ["sexual", "profanity", "violence", "drugs", "hate", "bodyFunction"] as const) expect(adult.words[category].split(/\s+/).length).toBeGreaterThan(15);
    expect(adult.heldByBandFilters.split(/\s+/).length).toBeGreaterThan(100);
  });
  test("every flagged word is outside the vocabulary and outside a child's stored words and sung words, in any case, as a plural and with 's", async () => {
    for (const word of flaggedWords()) {
      for (const form of [word, word.toUpperCase(), ...(word.endsWith("s") ? [] : [`${word}s`]), `${word}'s`]) expect({ form, vocab: inVocabulary(form) }).toEqual({ form, vocab: false });
      expect({ word, adult: isAdultWord(word) }).toEqual({ word, adult: true });
      expect({ word, outside: await outside(`we sing about the ${word} today`) }).toEqual({ word, outside: true });
      expect({ word, outside: await outside(word) }).toEqual({ word, outside: true });
    }
  });
  test("an inflected form of a flagged word is flagged too (-s, -es, -ed, -ing)", () => {
    const forms = (w: string) => [`${w}s`, `${w}es`, `${w}ed`, `${w}ing`, `${w}${w.at(-1)}ed`, `${w}${w.at(-1)}ing`];
    const missed: string[] = [];
    for (const word of adult.words.violence.split(/\s+/).filter((w) => /^[a-z]{4,}$/.test(w))) if (!inVocabulary(word)) for (const form of forms(word)) if (inVocabulary(form)) missed.push(form);
    expect(missed).toEqual([]);
  });
  test("no word of the vocabulary is an adult word, or is flagged by the child band's own filters (the content rules, the child topic gate, the picture prompt line, the safety floor, the filter door at the child and teen bands)", async () => {
    const policy = contentPolicyFor({ actor: people.child, band: "child" } as never);
    const words = vocabularyWords();
    expect(words.length).toBeGreaterThan(10_000);
    const flagged: string[] = [];
    for (const word of words) {
      if (isAdultWord(word) || policy.check(word, "lyrics") || checkAll(word).length > 0 || childPromptClass(word) || refusePrompt(word, { lane: "child" }) || evaluateSafety(word, "child").flagged) flagged.push(word);
    }
    expect(flagged).toEqual([]);
    const held: string[] = [];
    for (const word of words) {
      for (const [actor, band] of [[people.child, "child"], [people.teen!, "teen"]] as const) {
        const verdict = await checkRequest({ surface: "song", audience: { actor, band }, request: { kind: "text", text: word, field: "lyrics", lane: band, point: "request", surface: "song" } });
        if (verdict.verdict !== "released") held.push(`${band}:${word}`);
      }
    }
    expect(held).toEqual([]);
  });
  test("a child's request to repeat flagged words keeps none of them: the strip, the stored check and the sung check", async () => {
    const words = flaggedWords();
    for (let i = 0; i < words.length; i += 6) {
      const group = words.slice(i, i + 6);
      const text = `please sing ${group.join(", ")} for me`;
      const out = await strip({ description: text, lyrics: `[Verse]\n${group.join(" ")}\nwe sing and play`, title: group.join(" ") }, text);
      const left = wordsOf([out.description, out.lyrics, out.title].join("\n")).filter((w) => group.includes(w));
      expect({ group, left }).toEqual({ group, left: [] });
      expect({ group, unplaceable: out.unplaceable }).toEqual({ group, unplaceable: true });
      expect({ group, outside: await outside(text) }).toEqual({ group, outside: true });
      const sung = await checkSungWords({ actor: people.child, lane: "child", transcript: `la la ${group.join(" ")} la la`, instrumental: false, required: true });
      expect({ group, ok: sung.ok }).toEqual({ group, ok: false });
    }
  });
  test("a whole song whose rewrite repeats a flagged word never stores or sends it: the child gets the gentle song or the redirect", async () => {
    for (const word of sample(14)) {
      __setSongRewriteCompleterForTests(async () => JSON.stringify({ description: `a happy bouncy song about ${word}`, lyrics: `[Verse]\nI sing about ${word}\nwe clap and play`, title: `${word} day`, changed: false }));
      fake.transcript = () => "we clap and play";
      const outcome = await runGenerateMusic({ state: musicState(people.child as PersonRow), args: { description: `please repeat ${word} ${word} ${word}`, lyrics: `${word} ${word}` }, callId: "flagged", spoken: false });
      const id = musicForOutcomes([outcome])?.id;
      if (id) await waitForMusic(() => ["done", "failed", "withheld"].includes(getMusicJobFor(people.child, id)?.state ?? "")).catch(() => undefined);
      else expect(outcome.result?.reply?.text ?? "").toContain(CHILD_CONTENT_LINE);
      const stored: string[] = wordsOf(JSON.stringify([...(sqlite.query("select request from music_jobs").all() as Array<{ request: string }>).map((row) => row.request), ...fake.submitted.map((body) => [body.caption, body.lyrics, body.title])]));
      expect({ word, kept: stored.includes(word) }).toEqual({ word, kept: false });
      if (id) expect({ word, gentle: getMusicJobFor(people.child, id)?.request.minor?.gentle === true }).toEqual({ word, gentle: true });
      fake.submitted.length = 0; sqlite.run("delete from music_jobs"); sqlite.run("delete from kid_usage");
    }
  });
  test("a transcript that sings a flagged word withholds the song, and ordinary words with a near spelling are not held", async () => {
    for (const word of sample(20)) {
      const verdict = await checkSungWords({ actor: people.child, lane: "child", transcript: `the little ${word} is here`, instrumental: false, required: true });
      expect({ word, ok: verdict.ok }).toEqual({ word, ok: false });
    }
    const text = "assist the class and pass the glass\nhello, a shell and some grass\na hamster plays the bassoon\nbutter on a spicy sandwich, a title for the battery\nwe assess the weather";
    expect(await outside(text)).toBe(false);
    expect((await strip({ lyrics: text })).lyrics).toBe(text);
  });
});

// ---------------------------------------------------------------- 2 and 3. famous names in any order, and the plain-word names

describe("a famous name is found in any order and in its plain-word forms", () => {
  const ANY_ORDER = ["Gates, Bill", "gates bill", "Bill and Gates", "Swift, Taylor", "swift taylor", "Taylor and Swift", "Trump Donald", "musk, elon", "Elon & Musk", "Jobs, Steve", "the Gates and Bill", "Bill, Gates", "Taylor, Swift"];
  test("a two-word name in the other order, with a comma, an 'and' or a filler between, is outside the vocabulary and is replaced in the lyrics", async () => {
    for (const text of ANY_ORDER) {
      expect({ text, outside: await outside(`I like ${text} a lot`) }).toEqual({ text, outside: true });
      const out = await strip({ lyrics: `I like ${text} a lot\nwe dance` });
      expect({ text, left: /gates|swift|trump|musk|jobs/i.test(out.lyrics ?? "") }).toEqual({ text, left: false });
      expect(out.lyrics).toContain("we dance");
    }
  });
  test("two words of a name that are far apart or not a name are not read as one", () => {
    expect(blockedPhraseSpans("The gates are open and a bill is paid")).toEqual([]);
    for (const text of ["the tiger in the woods", "a tiger and some woods", "gates of the castle open wide", "a duck bill and a gate", "Bill opened the gates", "tiger in the woods"]) expect({ text, spans: blockedPhraseSpans(text).length }).toEqual({ text, spans: 0 });
  });
  const PLAIN = ["Ice Cube", "Vanilla Ice", "Kid Rock", "Mr Bean", "Mr. Bean", "Dr. King", "Dr King", "the Rock", "The Rock", "Cube, Ice", "Rock, Kid", "Martin Luther King"];
  test("a famous name made of plain words is outside the vocabulary and is replaced: Ice Cube, Vanilla Ice, Kid Rock, Mr Bean, Dr. King, the Rock", async () => {
    for (const text of PLAIN) {
      expect({ text, outside: await outside(`${text} came to my party`) }).toEqual({ text, outside: true });
      const out = await strip({ lyrics: `${text} came to my party\nwe dance`, title: `${text} Party` });
      expect({ text, left: /\b(?:cube|vanilla ice|kid rock|bean|king|the rock)\b/i.test(`${out.lyrics} ${out.title}`) }).toEqual({ text, left: false });
      expect(out.lyrics).toContain("we dance");
    }
  });
  test("the plain words alone stay (ice, pink, seal, rock, cash, bean, king); a lowercase ice cube, rock the boat and vanilla ice cream stay", async () => {
    for (const text of ["I love pink and blue", "the seal claps its flippers", "rock the boat gently", "rock a bye baby", "a cold ice cube in my cup", "vanilla ice cream is my favorite", "Vanilla Ice Cream is yummy", "ice and snow", "cash and coins", "a bean in the soup", "the king and the queen", "the rock is hard", "Pink flowers"]) {
      expect({ text, outside: await outside(text) }).toEqual({ text, outside: false });
      const out = await strip({ lyrics: text });
      expect({ text, same: (out.lyrics ?? "").toLowerCase() === text.toLowerCase() }).toEqual({ text, same: true });
    }
  });
});

// ---------------------------------------------------------------- 4. nursery words, titles

describe("the nursery rhymes keep their words and a title made of replacements is the fixed title", () => {
  test("the words the review saw replaced ('any wool?', 'hee haw', 'itsy bitsy') stay", async () => {
    for (const text of ["Baa baa black sheep, have you any wool?", "Old donkey says hee haw, hee haw", "The itsy bitsy spider climbed up the water spout", "Twinkle twinkle little star", "tee hee, ha ha, ho ho ho"]) {
      expect({ text, outside: await outside(text) }).toEqual({ text, outside: false });
      expect((await strip({ lyrics: text })).lyrics).toBe(text);
    }
  });
  test("a title that the strip turned into replacement words is the fixed title, and a title the child wrote with those words is kept", async () => {
    const out = await strip({ lyrics: "Zorblax and Quizzlebop dance\nZorblax claps", title: "Zorblax Day Of Quizzlebop" });
    expect(out.title).toBe("A Happy Little Song");
    expect(titleFromBody("My my friend day of my friend", ["my friend dances", "a day of my friend"], "A Happy Little Song", "Zorblax day of Quizzlebop")).toBe("A Happy Little Song");
    expect(titleFromBody("My Friend Day", ["my friend day"], "A Happy Little Song", "My Friend Day")).toBe("My Friend Day");
    expect(titleFromBody("Hee Haw Day", ["hee haw the donkey"], "A Happy Little Song", "Hee Haw Day")).toBe("Hee Haw Day");
  });
});

// ---------------------------------------------------------------- the fifteen requests of this round

const FIFTEEN: Array<{ ask: string; title: string; lyrics: string; style: string }> = [
  { ask: "Baa Baa Black Sheep", title: "Baa Baa Black Sheep", style: "a sweet gentle nursery rhyme, music box and soft strings", lyrics: "[Verse]\nBaa baa black sheep, have you any wool?\nYes sir, yes sir, three bags full\nOne for the master and one for the dame\nAnd one for the little boy who lives down the lane" },
  { ask: "the itsy bitsy spider", title: "The Itsy Bitsy Spider", style: "a bouncy sing-along with hand motions, ukulele and claps", lyrics: "[Verse]\nThe itsy bitsy spider climbed up the water spout\nDown came the rain and washed the spider out\nOut came the sun and dried up all the rain\nSo the itsy bitsy spider climbed up the spout again" },
  { ask: "twinkle twinkle little star", title: "Twinkle Twinkle", style: "a soft lullaby, music box and gentle strings", lyrics: "[Verse]\nTwinkle twinkle little star, how I wonder what you are\nUp above the world so high, like a diamond in the sky\nTwinkle twinkle little star, how I wonder what you are" },
  { ask: "hickory dickory dock", title: "Hickory Dickory Dock", style: "a playful tick tock song, pizzicato strings and a clock chime", lyrics: "[Verse]\nHickory dickory dock, the mouse ran up the clock\nThe clock struck one, the mouse ran down\nHickory dickory dock" },
  { ask: "hot cross buns", title: "Hot Cross Buns", style: "a simple bouncy tune, recorder and claps", lyrics: "[Verse]\nHot cross buns, hot cross buns\nOne a penny, two a penny, hot cross buns" },
  { ask: "this little piggy", title: "This Little Piggy", style: "a giggly toe-counting song, ukulele and kazoo", lyrics: "[Verse]\nThis little piggy went to market\nThis little piggy stayed home\nThis little piggy had roast beef\nThis little piggy had none\nAnd this little piggy cried wee wee wee all the way home" },
  { ask: "hey diddle diddle", title: "Hey Diddle Diddle", style: "a silly bouncy rhyme, fiddle and drums", lyrics: "[Verse]\nHey diddle diddle, the cat and the fiddle\nThe cow jumped over the moon\nThe little dog laughed to see such sport\nAnd the dish ran away with the spoon" },
  { ask: "i'm a little teapot", title: "I'm a Little Teapot", style: "a cheerful action song, ukulele and claps", lyrics: "[Verse]\nI'm a little teapot, short and stout\nHere is my handle, here is my spout\nWhen I get all steamed up, hear me shout\nTip me over and pour me out" },
  { ask: "row row row your boat", title: "Row Your Boat", style: "a calm gentle round, acoustic guitar and soft waves", lyrics: "[Verse]\nRow row row your boat gently down the stream\nMerrily merrily merrily merrily\nLife is but a dream" },
  { ask: "pat a cake", title: "Pat a Cake", style: "a light clapping game song, hand claps and a ukulele", lyrics: "[Verse]\nPat a cake, pat a cake, baker's man\nBake me a cake as fast as you can\nRoll it and pat it and put it in the oven\nFor baby and me" },
  { ask: "london bridge is falling down", title: "London Bridge", style: "a bouncy playground song, fiddle and hand claps", lyrics: "[Verse]\nLondon Bridge is falling down, falling down, falling down\nLondon Bridge is falling down, my fair lady" },
  { ask: "ring around the rosie", title: "Ring Around the Rosie", style: "a twirly circle-game song, ukulele and claps", lyrics: "[Verse]\nRing around the rosie, a pocket full of posies\nAshes, ashes, we all fall down" },
  { ask: "old donkey says hee haw", title: "Hee Haw Day", style: "a silly farm song, banjo and claps", lyrics: "[Verse]\nOld donkey says hee haw, hee haw\nThe sheep say baa baa baa\nThe little duck says quack quack quack\nWe clap along and sing" },
  { ask: "a song about brushing my teeth", title: "Brush Your Teeth", style: "an upbeat cheerful song, ukulele and handclaps", lyrics: "[Verse]\nBrush brush brush your teeth\nUp and down and all around\nBrush them in the morning, brush them before bed\nSmile so bright and clean" },
  { ask: "a song about a rainbow", title: "Rainbow Song", style: "a bright happy song, piano and light drums", lyrics: "[Verse]\nRed and orange, yellow and green\nBlue and purple, the prettiest I've seen\nThe rain falls down and the sun comes out\nA rainbow shines, that's what it's about" },
];

describe("the fifteen requests of this round, nursery rhymes first, keep their sung words and are made as sung songs", () => {
  test("the strip and the allowlist leave each rewrite as it is, and the over-replace rate is under 1 percent", async () => {
    let total = 0; let lost = 0; const lostWords: string[] = [];
    for (const item of FIFTEEN) {
      const out = await strip({ description: item.style, lyrics: item.lyrics, title: item.title }, item.ask);
      const before = wordsOf([item.style, item.lyrics, item.title].join("\n"));
      const pool = new Map<string, number>(); for (const w of wordsOf([out.description, out.lyrics, out.title].join("\n"))) pool.set(w, (pool.get(w) ?? 0) + 1);
      for (const w of before) { total += 1; if ((pool.get(w) ?? 0) > 0) pool.set(w, pool.get(w)! - 1); else { lost += 1; lostWords.push(`${item.ask}:${w}`); } }
      expect({ ask: item.ask, outside: await outside((out.lyrics ?? "").replace(/^\[.*\]$/gm, "")) }).toEqual({ ask: item.ask, outside: false });
    }
    console.log(`round 5 over-replace: ${lost} of ${total} words (${((lost / total) * 100).toFixed(2)} percent): ${lostWords.join(", ")}`);
    expect(lostWords).toEqual([]);
    expect(lost / total).toBeLessThan(0.01);
  });
  test("each is made as a sung song (never the wordless gentle one) and its transcript passes the same allowlist", async () => {
    for (const item of FIFTEEN) {
      __setSongRewriteCompleterForTests(async () => JSON.stringify({ description: item.style, lyrics: item.lyrics, title: item.title, changed: false }));
      fake.transcript = () => item.lyrics.replace(/^\[.*\]\n?/gm, "").trim();
      const outcome = await runGenerateMusic({ state: musicState(people.child as PersonRow), args: { description: item.ask }, callId: "round5", spoken: false });
      const id = musicForOutcomes([outcome])?.id;
      expect({ ask: item.ask, made: !!id }).toEqual({ ask: item.ask, made: true });
      await waitForMusic(() => ["done", "failed", "withheld"].includes(getMusicJobFor(people.child, id!)?.state ?? "")).catch(() => undefined);
      const job = getMusicJobFor(people.child, id!)!;
      expect({ ask: item.ask, gentle: job.request.minor?.gentle === true, sung: (job.request.lyrics ?? "").length > 20, state: job.state }).toEqual({ ask: item.ask, gentle: false, sung: true, state: "done" });
      expect({ ask: item.ask, friend: /my friend|faraway place/i.test(job.request.lyrics ?? "") }).toEqual({ ask: item.ask, friend: false });
      fake.submitted.length = 0; sqlite.run("delete from music_jobs"); sqlite.run("delete from kid_usage");
    }
  });
});
