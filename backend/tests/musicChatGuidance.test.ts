// P1: the chat model gets real tool guidance for the music and sound tools, and two rules are enforced in code:
// a sung song never reaches the engine without words, and an instrumental request is detected.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as llm from "@/lib/llm";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { installFakeMusicStack, musicState } from "./musicFixture";
import { SONG_MODEL_LINE } from "@/lib/music/lyricsWriter";
import { detectInstrumental, mergeStyle, runGenerateMusic } from "@/lib/music/tool";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import type { TurnState } from "@/lib/turnMachine/contract";

let people: ReturnType<typeof createBenchPeople>;
let fake: ReturnType<typeof installFakeMusicStack>;
let completeSpy: ReturnType<typeof spyOn> | undefined;
beforeEach(() => { resetDb(); people = createBenchPeople(); fake = installFakeMusicStack(); });
afterEach(() => { fake.restore(); completeSpy?.mockRestore(); completeSpy = undefined; });

const tagged = (parts: Array<[string, string[]]>) => parts.map(([tag, rows]) => `[${tag}]\n${rows.join("\n")}`).join("\n\n");
const quickLyrics = tagged([["Verse", ["Rain taps softly on the pane", "We make a boat and name the rain"]], ["Chorus", ["Sail, little paper boat, sail", "Follow the silver stream and sail", "Float away with me"]]]) + "\nOver the garden wall";
const draft = (over: Record<string, unknown> = {}) => ({ title: "Paper Boat", caption: "English, folk pop, female lead vocal, acoustic guitar, warm, 90 BPM", lyrics: quickLyrics, instrumental: false, language: "en", bpm: 90, key: "G major", ...over });
function model(answer: unknown) {
  completeSpy = spyOn(llm, "complete").mockImplementation((async () => (answer === null
    ? { ok: false, status: 503, code: "offline", error: "offline" }
    : { ok: true, value: { text: JSON.stringify(answer), model: "test" } })) as never);
}
const ask = (args: Record<string, unknown>) => runGenerateMusic({ state: musicState(people.owner), args, callId: "c", spoken: false });
const reply = (o: { result?: { reply?: { text?: string } } }) => o.result?.reply?.text ?? "";

describe("the model receives real guidance for the four media tools", () => {
  test("generate_music names the tags, the instrumental flag and the lyrics argument, and gives no line count", () => {
    const text = toolSpecFor("generate_music")!.description;
    expect(text).toContain("[Instrumental Break]"); expect(text).toContain("instrumental true"); expect(text).toContain("lyrics argument");
    expect(text).not.toMatch(/\d+ (lines|sung lines)/);
  });
  test("edit_music, make_sound and make_speech carry their own words", () => {
    expect(toolSpecFor("edit_music")!.description).toContain("rewrite_section");
    expect(toolSpecFor("edit_music")!.description).toContain("genre stays");
    expect(toolSpecFor("make_sound")!.description).toContain("default is 5");
    const speech = toolSpecFor("make_speech", "adult", { voiceoverAllowed: true } as unknown as TurnState);
    expect(speech?.description).toContain("exact words in script");
  });
  test("the schema no longer offers 60 seconds as a default to copy", () => {
    expect(JSON.stringify(toolSpecFor("generate_music")!.args)).not.toContain('"default":60');
  });
});

describe("detectInstrumental", () => {
  const table: Array<[string, boolean]> = [
    ["lofi beats", true], ["ambient music for studying", true], ["sad song about my dog", false], ["lofi beats with singing", false],
    ["a song with no vocals", true], ["lo-fi study mix", true], ["a movie soundtrack", true], ["karaoke version of a folk tune", true],
    ["background music for a party", true], ["a score for a western", true], ["beats with lyrics about rain", false], ["a song with no singing", true],
    ["a scoreboard anthem with words", false], ["an upbeat pop song with vocals", false],
  ];
  for (const [text, expected] of table) test(`${JSON.stringify(text)} is ${expected}`, () => { expect(detectInstrumental(text)).toBe(expected); });
});

describe("a chat song never reaches the engine without words", () => {
  test("lofi beats is sent instrumental with no lyrics writer call, and the reply offers the way back", async () => {
    model(draft());
    const out = await ask({ description: "lofi beats" });
    expect(completeSpy).not.toHaveBeenCalled();
    expect(fake.submitted).toHaveLength(1);
    expect(fake.submitted[0]!.lyrics).toBe("[Instrumental]");
    expect(JSON.stringify(fake.submitted[0])).toContain("[Instrumental]");
    expect(reply(out)).toContain("I made it instrumental. Say 'with singing' if you want words.");
  });
  test("an explicit instrumental false is respected and gets written lyrics", async () => {
    model(draft());
    await ask({ description: "lofi beats", instrumental: false, length: "quick" });
    expect(completeSpy).toHaveBeenCalledTimes(1);
  });
  test("a song with no lyrics asks the writer once and sends those words", async () => {
    model(draft());
    const out = await ask({ description: "sad song about my dog", length: "quick" });
    expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(fake.submitted).toHaveLength(1);
    expect(fake.submitted[0]!.lyrics).toContain("Sail, little paper boat, sail");
    expect(reply(out)).not.toContain("I made it instrumental");
  });
  test("lyrics the model sent are used as they are", async () => {
    model(draft());
    await ask({ description: "sad song about my dog", lyrics: quickLyrics, length: "quick" });
    expect(completeSpy).not.toHaveBeenCalled();
    expect(fake.submitted).toHaveLength(1);
  });
  test("when the writer fails the call returns its line and starts no job", async () => {
    model(null);
    const out = await ask({ description: "sad song about my dog", length: "quick" });
    expect(completeSpy).toHaveBeenCalled();
    expect(fake.submitted).toHaveLength(0);
    expect(reply(out)).toContain(SONG_MODEL_LINE);
    expect((out.result as { data?: { refused?: string } }).data?.refused).toBe("model_unavailable");
  });
});

describe("mergeStyle", () => {
  test("a short new style keeps the old one after it", () => {
    const merged = mergeStyle("folk, warm", "upbeat");
    expect(merged).toBe("upbeat, folk, warm");
  });
  test("a new style of four or more parts replaces the old one", () => {
    expect(mergeStyle("folk, warm", "English, reggae, male vocal, upbeat")).toBe("English, reggae, male vocal, upbeat");
  });
  test("repeats are dropped without regard to case and the result stops at 1200 characters", () => {
    expect(mergeStyle("Folk, warm", "folk, upbeat")).toBe("folk, upbeat, warm");
    expect(mergeStyle("a".repeat(1300), "upbeat").length).toBeLessThanOrEqual(1200);
  });
});
