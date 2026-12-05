import { afterEach, beforeEach, describe, expect, test, spyOn } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { musicJobs, people } from "@/db/schema";
import * as llm from "@/lib/llm";
import { parseDraft, writeSong, writeSongLyrics } from "@/lib/music/lyricsWriter";
import { runGenerateMusic } from "@/lib/music/tool";
import { cancelMusicJob, getMusicJobFor } from "@/lib/music/jobs";
import { installFakeMusicStack, musicState } from "./musicFixture";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

let fake: ReturnType<typeof installFakeMusicStack>;
let completeSpy: ReturnType<typeof spyOn>;
beforeEach(() => { resetDb(); fake = installFakeMusicStack(); });
afterEach(() => { fake.restore(); completeSpy?.mockRestore(); });
async function owner() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const tagged = (parts: Array<[string, string[]]>) => parts.map(([tag, rows]) => `[${tag}]\n${rows.join("\n")}`).join("\n\n");
const hook = ["Sail, little paper boat, sail", "Follow the silver stream and sail"];
const quickLyrics = tagged([["Verse", ["Rain taps softly on the pane", "We make a boat and name the rain"]], ["Chorus", [...hook, "Float away with me"]], ]) + "\nOver the garden wall";
const generated = quickLyrics;
const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix} line number ${i + 1} of the rainy day`);
const fullLyrics = tagged([["Verse", rows("First", 6)], ["Chorus", hook.concat(hook)], ["Verse", rows("Second", 6)], ["Chorus", hook.concat(hook)], ["Bridge", rows("Bridge", 4)], ["Chorus", hook.concat(hook)]]);
const CAPTION = "English, folk pop, female lead vocal, acoustic guitar, warm, gentle melody, 90 BPM";
const draft = (over: Record<string, unknown> = {}) => ({ title: "Paper Boat", caption: CAPTION, lyrics: quickLyrics, instrumental: false, language: "en", bpm: 90, key: "G major", ...over });
/** Each call answers the next text; the last text answers every later call. */
function model(...texts: Array<string | { ok: false }>) {
  const list = texts.length ? texts : [JSON.stringify(draft())];
  let call = 0;
  completeSpy = spyOn(llm, "complete").mockImplementation(async () => {
    const next = list[Math.min(call++, list.length - 1)]!;
    return (typeof next === "string" ? { ok: true, value: { text: next, model: "test" } } : { ok: false, status: 503, code: "offline", error: "offline" }) as never;
  });
}
const sent = (call: number) => (completeSpy.mock.calls[call]![1] as Array<{ role: string; content: string }>);
const lastUser = (call: number) => sent(call).filter((m) => m.role === "user").at(-1)!.content;
const asUser = (call: number) => JSON.parse(sent(call).filter((m) => m.role === "user")[0]!.content) as Record<string, unknown>;
async function make(client: TestClient, body: Record<string, unknown>) { return client.post("/api/music/songs", { idea: "a gentle song about rain", length: "quick", ...body }); }

describe("Create writes missing lyrics", () => {
  test("chat uses the writer caption, title and language just like Create", async () => {
    const spanish = "[Verse]\nLa lluvia cae sobre la ventana\nHacemos un barco de papel\n[Chorus]\nNavega, pequeño barco, navega\nSigue el arroyo de plata\nFlota junto a mí";
    model(JSON.stringify(draft({ language: "es", title: "Barquito", lyrics: spanish })));
    const { client, actor } = await owner();
    const routeResponse = await make(client, {});
    expect(routeResponse.status).toBe(201);
    const routeCard = await routeResponse.json() as { id: string };
    const routeBody = fake.submitted.at(-1)!;
    await cancelMusicJob(actor, routeCard.id);
    fake.submitted.length = 0;
    const state = musicState(actor); state.planBasis = { surfaceClass: "written" } as never;
    const result = await runGenerateMusic({ state, args: { description: "a gentle song about rain", length: "quick" }, callId: "chat-writer", spoken: false });
    expect(result.result?.reply?.text).toContain("I've started your song");
    expect(fake.submitted.at(-1)).toMatchObject({ caption: routeBody.caption, lyrics: routeBody.lyrics, bpm: routeBody.bpm, key: routeBody.key, language: routeBody.language });
    const job = db.select().from(musicJobs).all().at(-1)!;
    expect(JSON.parse(job.request)).toMatchObject({ title: "Barquito", description: CAPTION, language: "es" });
  });
  test("typed Spanish lyrics with Auto send Spanish to the Stack", async () => {
    const { actor } = await owner();
    const lyrics = "[Verse]\nLa lluvia cae sobre mi casa\nY tú caminas junto a mí\n[Chorus]\nMi corazón canta contigo\nLa noche brilla para ti";
    const state = musicState(actor); state.planBasis = { surfaceClass: "written" } as never;
    const result = await runGenerateMusic({ state, args: { description: "a song", lyrics }, callId: "typed-spanish", spoken: false });
    expect(result.status).toBe("succeeded");
    expect(fake.submitted.at(-1)?.language).toBe("es");
  });
  test("writes and sends lyrics when the field is blank", async () => {
    model(); const { client, actor } = await owner();
    const response = await make(client, { lyrics: "  " });
    expect(response.status).toBe(201); expect(completeSpy).toHaveBeenCalledTimes(1);
    const card = await response.json() as { id: string };
    const request = getMusicJobFor(actor, card.id)!.request;
    expect(request.lyrics).toBe(generated); expect(request.title).toBe("Paper Boat"); expect(request.bpm).toBe(90); expect(request.key).toBe("G major"); expect(request.language).toBe("en");
    expect(request.description).toBe(CAPTION);
  });
  test("keeps the person's own idea as asked when the caption replaces it, and the card returns it", async () => {
    model(); const { client, actor } = await owner();
    const response = await make(client, {});
    const card = await response.json() as { id: string; asked: string | null; description: string | null };
    const request = getMusicJobFor(actor, card.id)!.request;
    expect(request.description).toBe(CAPTION); expect(request.asked).toBe("a gentle song about rain");
    expect(card.asked).toBe("a gentle song about rain"); expect(card.description).toBe(CAPTION);
  });
  test("leaves asked out when the person's words stay the description", async () => {
    model(); const { client, actor } = await owner();
    const typed = await (await make(client, { lyrics: "[Verse]\nTyped words\n[Chorus]\nTyped hook" })).json() as { id: string; asked: string | null };
    expect(getMusicJobFor(actor, typed.id)!.request.asked).toBeUndefined(); expect(typed.asked).toBeNull();
  });
  test("leaves asked out for an instrumental, whose description is the person's own", async () => {
    model(); const { client, actor } = await owner();
    const plain = await (await make(client, { instrumental: true })).json() as { id: string; asked: string | null };
    expect(getMusicJobFor(actor, plain.id)!.request.asked).toBeUndefined(); expect(plain.asked).toBeNull();
  });
  test("asks for a strict schema with the song's own line target", async () => {
    model(); const { client } = await owner(); await make(client, {});
    const options = completeSpy.mock.calls[0]![2] as { temperature: number; response_format: { json_schema: { strict: boolean; schema: { additionalProperties: boolean; required: string[] } } } };
    expect(options.temperature).toBe(0.9); expect(options.response_format.json_schema.strict).toBe(true);
    expect(options.response_format.json_schema.schema.additionalProperties).toBe(false);
    expect(options.response_format.json_schema.schema.required).toEqual(["title", "caption", "lyrics", "instrumental", "language", "bpm", "key"]);
    expect(asUser(0)).toMatchObject({ idea: "a gentle song about rain", seconds: 45, lines: 6 });
  });
  test("keeps style words out of the idea and sends a short genre", async () => {
    model(); const { client } = await owner();
    await make(client, { idea: "a worker finds a hidden danger. Style: heavy metal, palm-muted riffs, double bass" });
    const user = asUser(0);
    expect(user.idea).toBe("a worker finds a hidden danger.");
    expect(JSON.stringify(user)).not.toMatch(/palm|double bass/i);
    expect(String(user.genre).split(/\s+/).length).toBeLessThanOrEqual(3);
  });
  test("retries music words and accepts a still-imperfect plainness draft after three calls", async () => {
    const aboutRiffs = "[Verse]\nI play my guitar\nThe riff is loud\nI strum each day\n[Chorus]\nI love my guitar\nI hear that riff";
    model(JSON.stringify(draft({ lyrics: aboutRiffs })), JSON.stringify(draft({ lyrics: aboutRiffs })), JSON.stringify(draft({ lyrics: aboutRiffs })));
    const { client } = await owner(); const response = await make(client, {});
    expect(response.status).toBe(201); expect(completeSpy).toHaveBeenCalledTimes(3);
    expect(lastUser(1)).toContain("wrote about instruments");
  });
  test("full song asks for 28 lines and keeps the bridge", async () => {
    model(JSON.stringify(draft({ lyrics: fullLyrics }))); const { client, actor } = await owner();
    const response = await make(client, { length: "full" });
    expect(response.status).toBe(201); expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(asUser(0)).toMatchObject({ seconds: 180, lines: 28 }); expect(sent(0)[0]!.content).toContain("28 sung lines");
    const card = await response.json() as { id: string };
    const request = getMusicJobFor(actor, card.id)!.request;
    expect(request.cut).toBeUndefined(); expect(request.lyrics).toContain("[Bridge]"); expect(request.lyrics!.match(/\[Chorus\]/g)).toHaveLength(3);
  });
  test("a wrong line count retries once and names the failure", async () => {
    model(JSON.stringify(draft({ lyrics: tagged([["Verse", rows("Long", 20)], ["Chorus", rows("Hook", 21)]]) })), JSON.stringify(draft({ lyrics: fullLyrics })));
    const { client } = await owner(); const response = await make(client, { length: "full" });
    expect(response.status).toBe(201); expect(completeSpy).toHaveBeenCalledTimes(2);
    expect(lastUser(1)).toContain("Your last answer had 41 lines; write 28");
  });
  test("bad tag is rejected", async () => {
    model(JSON.stringify(draft({ lyrics: "[Verse 1]\nRain taps softly\nWe make a boat\n[Chorus]\nSail, little boat\nSail away\nSail home" }))); const { client } = await owner();
    const response = await make(client, {});
    expect(response.status).toBe(503); expect(completeSpy).toHaveBeenCalledTimes(2); expect(lastUser(1)).toContain("[Verse 1]");
    expect(fake.submitted).toHaveLength(0);
  });
  test("a bridge is rejected in a quick song", async () => {
    model(JSON.stringify(draft({ lyrics: "[Verse]\nRain taps softly\nWe make a boat\n[Chorus]\nSail, little boat\nSail away\n[Bridge]\nHome again" }))); const { client } = await owner();
    expect((await make(client, {})).status).toBe(503); expect(fake.submitted).toHaveLength(0);
  });
  test("Spanish request with English lyrics retries", async () => {
    const spanish = "[Verse]\nLa lluvia canta en la ventana\nHacemos un barco de papel\n[Chorus]\nNavega, barquito, navega\nSigue el arroyo de plata\nHasta el mar";
    model(JSON.stringify(draft({ language: "es" })), JSON.stringify(draft({ language: "es", lyrics: spanish, title: "Barquito" })));
    const { client, actor } = await owner(); const response = await make(client, { language: "es" });
    expect(response.status).toBe(201); expect(completeSpy).toHaveBeenCalledTimes(2);
    expect(asUser(0).language).toBe("Spanish"); expect(sent(0)[0]!.content).toContain("in Spanish"); expect(lastUser(1)).toContain("was not Spanish");
    const card = await response.json() as { id: string }; const request = getMusicJobFor(actor, card.id)!.request;
    expect(request.lyrics).toBe(spanish); expect(request.language).toBe("es");
  });
  test("Auto language takes the language the model detected", async () => {
    model(JSON.stringify(draft({ language: "Portuguese" }))); const { client, actor } = await owner();
    const response = await make(client, {}); const card = await response.json() as { id: string };
    expect(asUser(0).language).toContain("same language as the idea"); expect(getMusicJobFor(actor, card.id)!.request.language).toBe("pt");
  });
  test("model failure returns 503 with a plain line and makes no song", async () => {
    model({ ok: false }); const { client } = await owner(); const response = await make(client, {});
    const body = await response.json() as { error: string };
    expect(response.status).toBe(503); expect(body.error).toContain("did not answer"); expect(completeSpy).toHaveBeenCalledTimes(1); expect(fake.submitted).toHaveLength(0);
  });
  test("refused generated lyrics return 422 and make no song", async () => {
    model(JSON.stringify(draft({ lyrics: "[Verse]\nA sexual song about children" }))); const { client } = await owner();
    const response = await make(client, {}); const body = await response.json() as { error: string };
    expect(response.status).toBe(422); expect(body.error).toContain("never allowed"); expect(completeSpy).toHaveBeenCalledTimes(1); expect(fake.submitted).toHaveLength(0);
  });
  test("given title, bpm and key are kept", async () => {
    model(JSON.stringify(draft({ title: "Model Title", bpm: 140, key: "A minor" }))); const { client, actor } = await owner();
    const response = await make(client, { title: "Mine", bpm: 100, key: "D minor" }); const card = await response.json() as { id: string };
    const request = getMusicJobFor(actor, card.id)!.request;
    expect(request.title).toBe("Mine"); expect(request.bpm).toBe(100); expect(request.key).toBe("D minor");
    expect(request.description).toEndWith("100 BPM"); expect(asUser(0)).toMatchObject({ title: "Mine", bpm: 100, key: "D minor" });
  });
  test("an idea that asks for no singing becomes an instrumental", async () => {
    model(JSON.stringify(draft({ instrumental: true, lyrics: "[Instrumental]" }))); const { client, actor } = await owner();
    const response = await make(client, {}); const card = await response.json() as { id: string };
    expect(response.status).toBe(201); expect(getMusicJobFor(actor, card.id)!.request.instrumental).toBe(true); expect(fake.submitted.at(-1)?.lyrics).toBe("[Instrumental]");
  });
  test("never cut mid-line", async () => {
    const long = tagged([["Verse", rows("Alpha", 20)], ["Chorus", rows("Beta", 21)]]);
    model(JSON.stringify(draft({ lyrics: long }))); const { client, actor } = await owner();
    const response = await make(client, { length: "full" }); const card = await response.json() as { id: string };
    expect(response.status).toBe(201); expect(completeSpy).toHaveBeenCalledTimes(2);
    const kept = getMusicJobFor(actor, card.id)!.request.lyrics!;
    const sung = kept.split("\n").filter((l) => l && !l.startsWith("["));
    expect(sung).toHaveLength(28); for (const row of sung) expect(long.split("\n")).toContain(row);
  });
  test("keeps typed lyrics unchanged without calling the writer", async () => {
    model(); const { client, actor } = await owner(); const lyrics = "[Verse]\nTyped words\n[Chorus]\nTyped hook";
    const response = await make(client, { lyrics }); const card = await response.json() as { id: string };
    expect(response.status).toBe(201); expect(completeSpy).not.toHaveBeenCalled(); expect(getMusicJobFor(actor, card.id)?.request.lyrics).toBe(lyrics);
  });
  test("does not write lyrics for an instrumental", async () => {
    model(); const { client, actor } = await owner(); const response = await make(client, { instrumental: true });
    const card = await response.json() as { id: string };
    expect(response.status).toBe(201); expect(completeSpy).not.toHaveBeenCalled(); expect(getMusicJobFor(actor, card.id)?.request.instrumental).toBe(true);
    expect(fake.submitted.at(-1)?.lyrics).toBe("[Instrumental]");
  });
});

describe("parseDraft", () => {
  test("fenced JSON and array lyrics parse", () => {
    const fenced = "```json\n" + JSON.stringify({ title: "T", caption: CAPTION, lyrics: ["[Verse]", "one", "two"], instrumental: false, language: "en", bpm: "96", key: "C#m" }) + "\n```";
    expect(parseDraft(fenced)).toMatchObject({ lyrics: "[Verse]\none\ntwo", bpm: 96, key: "C#m", title: "T" });
  });
  test("clamps and drops bad fields", () => {
    const parsed = parseDraft(JSON.stringify(draft({ bpm: 900, key: "H flat", title: "x".repeat(90), caption: "y".repeat(1500) })))!;
    expect(parsed.bpm).toBe(300); expect(parsed.key).toBeUndefined(); expect(parsed.title).toHaveLength(60); expect(parsed.caption).toHaveLength(1000);
    expect(parseDraft("not json")).toBeNull(); expect(parseDraft(JSON.stringify(draft({ lyrics: "" })))).toBeNull();
  });
});

describe("writeSong", () => {
  test("returns a typed error, never null", async () => {
    model({ ok: false });
    expect(await writeSong({ idea: "a song about rain", seconds: 45 })).toMatchObject({ ok: false, code: "model_unavailable" });
  });
  test("writeSongLyrics is the thin wrapper: null on failure, the words on success", async () => {
    model({ ok: false });
    expect(await writeSongLyrics({ description: "a song about rain", seconds: 45 })).toBeNull();
    model(JSON.stringify(draft({ lyrics: tagged([["Verse", rows("A", 8)], ["Chorus", rows("B", 4)]]) })));
    const words = await writeSongLyrics({ description: "a song about rain", seconds: 45 });
    const typed = await writeSong({ idea: "a song about rain", seconds: 45 });
    expect(typeof words === "string" || words === null).toBe(true);
    expect(words).toBe(typed.ok ? typed.song.lyrics : null);
  });
  test("a trimmed answer is accepted only when its tags are valid", async () => {
    model(JSON.stringify(draft({ lyrics: tagged([["Verse", rows("A", 20)], ["Verse 2", rows("B", 21)]]) })));
    expect(await writeSong({ idea: "a song about rain", seconds: 180 })).toMatchObject({ ok: false, code: "bad_output" });
  });
});
