// CONTENT-POLICY-04 / MUSIC-GEN-22 (design note 18.7): the turn gates offer `generate_music` to a teen and a child exactly where the picture lane's
// switches allow it, and nothing else of music. The offer, the policy node, the composer's Song mode and the Make a song route each follow the
// same one function (`musicNewSongAllowed`); every other music door stays adult only. Offline: a fake Stack, a fake chat model.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people as peopleTable } from "@/db/schema";
import { resetDb } from "./reset-db";
import { addBenchTeen, createBenchPeople } from "../scripts/bench/conversationRunner";
import { installFakeMusicStack, musicState, waitForMusic } from "./musicFixture";
import { sqlite } from "@/db";
import { listConversationTurns } from "@/lib/conversationHistory";
import { child as childAuth, owner as ownerAuth, teen as teenAuth } from "./support/testAuth";
import { __setSongRewriteCompleterForTests } from "@/lib/music/minorSong";
import { __setMinorSongLanesForTests, musicDenial, musicNewSongAllowed, musicOwnEditAllowed, type MusicAudience } from "@/lib/music/policy";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { resolveTurnBudgetBase } from "@/lib/turnMachine/budget";
import { __resetToolGateLatchForTests, budgetWithTurnToolGates } from "@/lib/turnMachine/toolGates";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import { composerModesFor } from "@/lib/composer/modes";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { __resetMakingHealthForTests } from "@/lib/roleHealth";
import { __resetChatPauseTrackingForTests } from "@/lib/healthSnapshot";
import { KIDS_KEY, KID_ENABLED_KEY } from "@/lib/pictures/lane";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { TestClient } from "./client";
import type { PersonRow } from "@/types";

let people: ReturnType<typeof createBenchPeople>;
let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => {
  resetDb(); people = createBenchPeople(); addBenchTeen(people); fake = installFakeMusicStack(); __resetToolGateLatchForTests();
  __setMinorSongLanesForTests(true);
  __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
  __setSongRewriteCompleterForTests(async () => JSON.stringify({ description: "a happy, light, bouncy kids song about rain", lyrics: "", title: "Rain Song", changed: true }));
});
afterEach(() => { __setMinorSongLanesForTests(null); __setSongRewriteCompleterForTests(null); fake.restore(); __resetStackEngineForTests(); __resetMakingHealthForTests(); __setMusicStatusForTests(undefined); });

const audience = (actor: PersonRow, over: Partial<MusicAudience> = {}): MusicAudience => ({ actor, band: actor.role === "child" ? "child" : actor.role === "teen" ? "teen" : "adult", surface: "chat", surfaceClass: "written", spoken: false, ...over });
const teen = () => people.teen!;
async function offered(actor: PersonRow, band: "child" | "teen" | "adult", over: Record<string, unknown> = {}): Promise<string[]> {
  const gated = await budgetWithTurnToolGates({ budget: resolveTurnBudgetBase(undefined, "adult"), actor, band, surface: "chat", surfaceClass: "written", spoken: false, temporary: false, bare: false, ephemeral: false, text: "make me a song", musicEditAvailable: () => false, ...over } as never);
  return gated.budget.tools_offered;
}
const MUSIC_TOOLS = ["generate_music", "edit_music", "make_sound", "get_score", "make_band", "edit_band", "make_album", "edit_album", "make_song_style", "edit_song_style"];

describe("one function decides who may make a song, and it follows the picture lane's switches", () => {
  test("a teen and a child may start a song and edit their own, only on their own written screen", () => {
    for (const actor of [people.child, teen()]) {
      expect(musicNewSongAllowed(audience(actor))).toBe(true);
      expect(musicOwnEditAllowed(audience(actor))).toBe(true);
      expect(musicDenial(audience(actor))).toBe("minor");
      for (const over of [{ spoken: true }, { surfaceClass: "glance" as const }, { surface: "tv" as const }]) {
        expect(musicNewSongAllowed(audience(actor, over))).toBe(false);
        expect(musicOwnEditAllowed(audience(actor, over))).toBe(false);
      }
      expect(musicNewSongAllowed(audience({ ...actor, role: "guest" }))).toBe(false);
    }
    __setMinorSongLanesForTests(false);
    for (const actor of [people.child, teen()]) { expect(musicNewSongAllowed(audience(actor))).toBe(false); expect(musicOwnEditAllowed(audience(actor))).toBe(false); }
    expect(musicNewSongAllowed(audience(people.owner))).toBe(true);
  });
  test("the household's kid switch, the child's own switch and the household music switch close it", () => {
    setHouseholdSettingValue(KIDS_KEY, false);
    expect(musicNewSongAllowed(audience(people.child))).toBe(false);
    expect(musicNewSongAllowed(audience(teen()))).toBe(true);
    setHouseholdSettingValue(KIDS_KEY, true);
    expect(setValue(people.owner, `person:${people.child.id}`, KID_ENABLED_KEY, false).ok).toBe(true);
    expect(musicNewSongAllowed(audience(people.child))).toBe(false);
    expect(setValue(people.owner, `person:${people.child.id}`, KID_ENABLED_KEY, true).ok).toBe(true);
    setHouseholdSettingValue("generation.music.enabled", false);
    for (const actor of [people.child, teen(), people.owner]) { expect(musicNewSongAllowed(audience(actor))).toBe(false); expect(musicOwnEditAllowed(audience(actor))).toBe(false); }
  });
});

describe("the turn's tool offer", () => {
  test("a teen and a child are offered generate_music and no other music tool", async () => {
    for (const [actor, band] of [[people.child, "child"], [teen(), "teen"]] as const) {
      const tools = await offered(actor, band);
      expect(tools).toContain("generate_music");
      for (const id of MUSIC_TOOLS.filter((t) => t !== "generate_music")) expect(tools).not.toContain(id);
    }
  });
  test("an adult is offered the same tools as before", async () => {
    const tools = await offered(people.owner, "adult");
    expect(tools).toContain("generate_music");
  });
  test("with the lanes closed, a switch off, a spoken turn, a shared screen or no music model a minor is offered no music tool", async () => {
    const none = async (actor: PersonRow, band: "child" | "teen", over: Record<string, unknown> = {}) => { __resetToolGateLatchForTests(); const tools = await offered(actor, band, over); for (const id of MUSIC_TOOLS) expect(tools).not.toContain(id); };
    __setMinorSongLanesForTests(false);
    await none(people.child, "child"); await none(teen(), "teen");
    __setMinorSongLanesForTests(true);
    await none(people.child, "child", { spoken: true }); await none(teen(), "teen", { surfaceClass: "glance" }); await none(people.child, "child", { surface: "tv" });
    await none(people.child, "child", { bare: true });
    setHouseholdSettingValue(KIDS_KEY, false);
    await none(people.child, "child");
    setHouseholdSettingValue(KIDS_KEY, true);
    __setMusicStatusForTests(null);
    await none(people.child, "child"); await none(teen(), "teen");
  });
  test("an adult on a child's turn (a shared screen band) gets the child's offer, never the adult tools", async () => {
    const tools = await offered(people.owner, "child");
    expect(tools).toContain("generate_music");
    for (const id of MUSIC_TOOLS.filter((t) => t !== "generate_music")) expect(tools).not.toContain(id);
  });
  test("edit_music is offered to a minor only when the chat already holds a song, and only with the lane open", async () => {
    expect(await offered(people.child, "child", { musicEditAvailable: () => false })).not.toContain("edit_music");
    __resetToolGateLatchForTests();
    expect(await offered(people.child, "child", { musicEditAvailable: () => true })).toContain("edit_music");
    __resetToolGateLatchForTests();
    expect(await offered(teen(), "teen", { musicEditAvailable: () => true })).toContain("edit_music");
    __resetToolGateLatchForTests(); __setMinorSongLanesForTests(false);
    expect(await offered(people.child, "child", { musicEditAvailable: () => true })).not.toContain("edit_music");
  });
});

describe("the policy node binds a forged call", () => {
  const call = (state: ReturnType<typeof musicState>, tool: string, args: Record<string, unknown> = { description: "a happy song" }) =>
    policyNode(state, { calls: [{ id: "c", tool, args }] } as never, new AbortController().signal).then((result) => result.output.entries[0]?.decision);
  const stateFor = (actor: PersonRow) => { const state = musicState(actor); state.musicAllowed = false; state.musicEditAllowed = false; return state; };
  test("generate_music for a minor needs the song offer; the adult-only flags do not open it", async () => {
    for (const actor of [people.child, teen()]) {
      const state = stateFor(actor);
      expect(await call(state, "generate_music")).toEqual({ allow: false, reason: "music_not_here" });
      state.musicAllowed = true; state.musicEditAllowed = true;
      expect(await call(state, "generate_music")).toEqual({ allow: false, reason: "music_not_here" });
      state.musicSongAllowed = true;
      expect(await call(state, "generate_music")).toEqual({ allow: true });
    }
  });
  test("a minor's forged make_sound, studio, band, album and style calls are refused even with every flag set", async () => {
    for (const actor of [people.child, teen()]) {
      const state = stateFor(actor);
      state.musicAllowed = true; state.musicEditAllowed = true; state.musicSongAllowed = true; state.musicMinorEditAllowed = true;
      for (const tool of ["make_sound", "make_band", "make_album", "make_song_style"]) {
        const decision = await call(state, tool, { description: "x" });
        expect(decision).toMatchObject({ allow: false });
      }
    }
  });
  test("edit_music for a minor needs its own offer", async () => {
    for (const actor of [people.child, teen()]) {
      const state = stateFor(actor);
      state.musicEditAllowed = true;
      expect(await call(state, "edit_music", { track: "latest", change: "remake" })).toEqual({ allow: false, reason: "music_not_here" });
      state.musicMinorEditAllowed = true;
      expect(await call(state, "edit_music", { track: "latest", change: "remake" })).toEqual({ allow: true });
    }
  });
  test("the minor line still refuses a forged call for a minor with the offer set", async () => {
    const state = stateFor(people.child); state.musicSongAllowed = true;
    expect(await call(state, "generate_music", { description: "a song", lyrics: "naked child" })).toEqual({ allow: false, reason: "music_refused_minor" });
  });
  test("an adult's calls are unchanged: musicAllowed offers generate_music", async () => {
    const state = stateFor(people.owner);
    expect(await call(state, "generate_music")).toEqual({ allow: false, reason: "music_not_here" });
    state.musicAllowed = true;
    expect(await call(state, "generate_music")).toEqual({ allow: true });
  });
  test("a person who turned into a teen between turns is judged by the stricter lane", async () => {
    const state = stateFor(people.owner); state.musicAllowed = true;
    db.update(peopleTable).set({ role: "teen" }).where(eq(peopleTable.id, state.actor.id)).run();
    state.actor = { ...state.actor, role: "teen" };
    expect(await call(state, "generate_music")).toEqual({ allow: false, reason: "music_not_here" });
  });
});

describe("the composer", () => {
  const stackAll = () => __setStackClientForTests({
    roles: async () => ({ roles: ["chat", "image", "video", "tts"].map((id) => ({ id, state: { state: id === "chat" ? "ready" : "installed" } })) }),
    memory: async () => ({ watchdog: { level: "normal", generation_paused: false } }),
    getCodingMode: async () => ({ mode: "normal", target: "normal", state: "stable" }),
  } as never);
  const ids = async (actor: PersonRow) => (await composerModesFor(actor)).modes.map((m) => m.id);
  test("a teen and a child are offered the Song mode and never the Sound mode; an adult keeps both", async () => {
    stackAll(); setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
    for (const actor of [people.child, teen()]) { const list = await ids(actor); expect(list).toContain("song"); expect(list).not.toContain("sound"); }
    const adult = await ids(people.owner);
    expect(adult).toContain("song"); expect(adult).toContain("sound");
  });
  test("with the lanes closed or a switch off, a minor sees no music mode", async () => {
    stackAll(); setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
    __setMinorSongLanesForTests(false);
    for (const actor of [people.child, teen()]) { const list = await ids(actor); expect(list).not.toContain("song"); expect(list).not.toContain("sound"); }
    __setMinorSongLanesForTests(true);
    setHouseholdSettingValue(KIDS_KEY, false);
    expect(await ids(people.child)).not.toContain("song");
  });
});

describe("the Make a song route", () => {
  beforeEach(() => { resetDb(); });
  test("a child and a teen make a new song through the one chokepoint; sounds, edits and styles stay closed", async () => {
    const { client: ownerClient } = await ownerAuth();
    const teenClient: TestClient = await teenAuth(ownerClient);
    const { client: childClient } = await childAuth(ownerClient);
    for (const client of [childClient, teenClient]) {
      const status = await client.get("/api/music/status");
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({ can_make: true, can_make_sound: false, sound_model: false, file_effects: false, tiers: ["standard"] });
      const made = await client.post("/api/music/songs", { idea: "a happy song about rain", instrumental: true });
      expect(made.status).toBe(201);
      const refused = await client.post("/api/music/songs", { idea: "a happy song about rain", instrumental: true, band: "mband-abcdef" });
      expect(refused.status).toBe(422);
      for (const extra of [{ takes: 2 }, { tier: "max" }, { song_style: "sstyle-abcdef" }]) expect((await client.post("/api/music/songs", { idea: "a happy song about rain", instrumental: true, ...extra })).status).toBe(422);
      expect((await client.post("/api/music/sounds", { description: "a door", seconds: 3 })).status).toBe(403);
      expect((await client.post("/api/music/jobs/nope/restyle", { style: "jazz" })).status).toBe(403);
    }
    // The child's request is the rewrite and the song is Quick with the sung-word check asked for.
    await waitForMusic(() => fake.submitted.length >= 2);
    expect(sqlite.query("select count(*) as n from music_jobs").get()).toEqual({ n: 2 });
    expect(fake.submitted.map((body) => body.duration_s)).toEqual(expect.arrayContaining([expect.any(Number)]));
  });
  test("a minor's own title and idea are never copied into the chat record the page writes", async () => {
    const { client: ownerClient } = await ownerAuth();
    const { client: childClient, row } = await childAuth(ownerClient);
    const made = await childClient.post("/api/music/songs", { idea: "a heavy rock song about a haunted pumpkin", title: "Haunted Pumpkin Metal", instrumental: true });
    expect(made.status).toBe(201);
    const card = await made.json() as { conversation_id?: string | null };
    expect(card.conversation_id).toBeTruthy();
    const turns = listConversationTurns(row as PersonRow, card.conversation_id!);
    expect(turns.ok).toBe(true);
    const stored = JSON.stringify(turns.ok ? turns.value : []) + JSON.stringify(sqlite.query("select * from music_jobs").all()) + JSON.stringify(fake.submitted);
    expect(stored).not.toContain("Haunted Pumpkin Metal");
    expect(stored).not.toContain("haunted");
  });
  test("with the lanes closed the route refuses a minor", async () => {
    __setMinorSongLanesForTests(false);
    const { client: ownerClient } = await ownerAuth();
    const { client: childClient } = await childAuth(ownerClient);
    expect((await childClient.post("/api/music/songs", { idea: "a happy song about rain", instrumental: true })).status).toBe(403);
    expect(fake.submitted).toHaveLength(0);
  });
});
