import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, musicJobs, people } from "@/db/schema";
import * as llm from "@/lib/llm";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { installFakeMusicStack } from "./musicFixture";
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
const LYRICS = "[Verse]\nRain taps softly on the pane\nWe make a boat and name the rain\n[Chorus]\nSail, little paper boat, sail\nFollow the silver stream and sail\nFloat away with me";
const CAPTION = "English, folk pop, female lead vocal, acoustic guitar, warm, gentle melody, 90 BPM";
const draft = (over: Record<string, unknown> = {}) => ({ title: "Paper Boat", caption: CAPTION, lyrics: LYRICS, instrumental: false, language: "en", bpm: 90, key: "G major", ...over });
function model(...texts: string[]) {
  const list = texts.length ? texts : [JSON.stringify(draft())]; let call = 0;
  completeSpy = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: list[Math.min(call++, list.length - 1)]!, model: "test" } }) as never);
}
const counts = () => ({ jobs: db.select().from(musicJobs).all().length, chats: db.select().from(conversations).all().length });
const draftIt = (client: TestClient, body: Record<string, unknown> = {}) => client.post("/api/music/songs/draft", { idea: "a gentle song about rain", length: "quick", ...body });
const roleOf = (actor: { id: string }, role: "child" | "teen" | "guest") => { db.update(people).set({ role }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id); };

describe("POST /api/music/songs/draft", () => {
  test("returns the expansion and creates no job and no conversation", async () => {
    model(); const { client } = await owner(); const before = counts();
    const response = await draftIt(client);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ title: "Paper Boat", caption: CAPTION, lyrics: LYRICS, instrumental: false, language: "en", bpm: 90, key: "G major", seconds: 40, cut: false });
    expect(counts()).toEqual(before); expect(fake.submitted).toHaveLength(0);
  });
  test("the person's style tags and the instrumental choice reach the writer", async () => {
    model(JSON.stringify(draft({ instrumental: true, lyrics: "[Instrumental]" }))); const { client } = await owner();
    const response = await draftIt(client, { tags: ["jazz", "piano"], instrumental: true });
    const body = await response.json() as { instrumental: boolean; lyrics: string };
    expect(body.instrumental).toBe(true); expect(body.lyrics).toBe("[Instrumental]");
    const user = JSON.parse((completeSpy.mock.calls[0]![1] as Array<{ role: string; content: string }>).find((m) => m.role === "user")!.content) as { idea: string; genre?: string; instrumental?: boolean };
    expect(user.genre).toBe("jazz"); expect(user.instrumental).toBe(true);
  });
  test("an empty idea works only with a theme seed, and the seed picks a flavor", async () => {
    model(); const { client } = await owner();
    expect((await client.post("/api/music/songs/draft", { idea: "", length: "quick" })).status).toBe(422);
    expect(completeSpy).not.toHaveBeenCalled();
    const ideaFor = async (seed: string) => {
      expect((await client.post("/api/music/songs/draft", { idea: "  ", theme_seed: seed, length: "quick" })).status).toBe(200);
      return (JSON.parse((completeSpy.mock.calls.at(-1)![1] as Array<{ role: string; content: string }>).find((m) => m.role === "user")!.content) as { idea: string }).idea;
    };
    const first = await ideaFor("a");
    expect(first.length).toBeGreaterThan(10); expect(await ideaFor("a")).toBe(first);
    const seen = new Set([first]); for (const seed of ["b", "c", "d", "e", "f"]) seen.add(await ideaFor(seed));
    expect(seen.size).toBeGreaterThan(1);
  });
  test("403 with the household switch off, for a guest and for a minor", async () => {
    model(); const { client, actor } = await owner();
    setHouseholdSettingValue("generation.music.enabled", false);
    expect((await draftIt(client)).status).toBe(403);
    setHouseholdSettingValue("generation.music.enabled", true);
    for (const role of ["guest", "teen", "child"] as const) { roleOf(actor, role); expect((await draftIt(client)).status).toBe(403); }
    expect(completeSpy).not.toHaveBeenCalled();
  });
  test("403 with the refusal line for a refused prompt, and for refused written words", async () => {
    model(); const { client } = await owner();
    const refused = await draftIt(client, { idea: "sexual content about children" });
    expect(refused.status).toBe(403); expect((await refused.json() as { error: string }).error.length).toBeGreaterThan(10);
    expect(completeSpy).not.toHaveBeenCalled();
    completeSpy.mockRestore(); model(JSON.stringify(draft({ lyrics: "[Chorus]\nsexual content about children" })));
    expect((await draftIt(client)).status).toBe(403);
  });
  test("503 without the engine", async () => {
    model(); const { client } = await owner(); __setMusicStatusForTests(null);
    expect((await draftIt(client)).status).toBe(503); expect(completeSpy).not.toHaveBeenCalled();
  });
  test("422 with the plain line when the writer fails", async () => {
    model("not json at all"); const { client } = await owner();
    const response = await draftIt(client);
    expect(response.status).toBe(422);
    expect((await response.json() as { error: string }).error).toBe("Home could not write that. Try again or write your own.");
  });
  test("says when the words are longer than the song can be", async () => {
    const long = Array.from({ length: 5 }, (_, s) => `[${s % 2 ? "Chorus" : "Verse"}]\n${Array.from({ length: 6 }, (_, i) => `Line ${s}-${i} of the long rainy song`).join("\n")}`).join("\n\n");
    model(JSON.stringify(draft({ lyrics: long }))); __setMusicStatusForTests(readyMusicStatusForTests({ limits: { min_seconds: 10, max_seconds: 60 } }));
    const { client } = await owner();
    const body = await (await draftIt(client, { length: "full" })).json() as { cut: boolean; seconds: number };
    expect(body.cut).toBe(true); expect(body.seconds).toBe(60);
  });
});

describe("POST /api/music/songs/plan", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => `Sung line number ${i + 1} of the day`).join("\n");
  test("fits words under the ceiling and writes nothing", async () => {
    const { client } = await owner(); const before = counts();
    const response = await client.post("/api/music/songs/plan", { lyrics: `[Verse]\n${rows(6)}\n[Chorus]\n${rows(4)}`, length: "full" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ seconds: 70, max_seconds: 600, cut_lines: 0, cut: false });
    expect(counts()).toEqual(before);
  });
  test("reports cut:true when the lyrics are too long for max_seconds", async () => {
    __setMusicStatusForTests(readyMusicStatusForTests({ limits: { min_seconds: 10, max_seconds: 60 } }));
    const { client } = await owner();
    const body = await (await client.post("/api/music/songs/plan", { lyrics: `[Verse]\n${rows(6)}\n[Chorus]\n${rows(6)}\n[Verse]\n${rows(6)}`, length: "full" })).json() as { cut: boolean; cut_lines: number; seconds: number; max_seconds: number };
    expect(body.cut).toBe(true); expect(body.max_seconds).toBe(60); expect(body.seconds).toBe(60); expect(body.cut_lines).toBeGreaterThan(0);
  });
  test("an instrumental has nothing to cut, and the gate applies", async () => {
    const { client, actor } = await owner();
    const body = await (await client.post("/api/music/songs/plan", { lyrics: rows(120), instrumental: true, length: "quick" })).json() as { cut: boolean; cut_lines: number };
    expect(body.cut).toBe(false); expect(body.cut_lines).toBe(0);
    roleOf(actor, "guest"); expect((await client.post("/api/music/songs/plan", { lyrics: rows(3) })).status).toBe(403);
  });
});
