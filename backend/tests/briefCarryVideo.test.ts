import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { eq } from "drizzle-orm";
import { installFakeVideoStack, type FakeVideoStack } from "./videoFixture";
import { runGenerateVideo } from "@/lib/videos/tool";
import { __setVideoBriefRunnerForTests } from "@/lib/videos/tool";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";
import { __resetVideoAdapterCacheForTests } from "@/lib/videos/adapters";
import { emptyBrief, field } from "@/lib/media/brief/schema";
import { renderBriefOf, soundSentenceOf } from "@/lib/media/brief/render";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import type { TurnState } from "@/lib/turnMachine/contract";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { newConversationTurnId } from "@/lib/id";
import { logTurn } from "@/lib/conversationHistory";
import { makeAudienceOf } from "@/lib/videos/make";
import { __setVideoPollMsForTests } from "@/lib/videos/jobs";
import { until } from "./pictureFixture";

let video: FakeVideoStack;
beforeEach(() => {
  resetDb(); __resetVideoAdapterCacheForTests(); video = installFakeVideoStack(); video.door = true; video.catalogFields = undefined; process.env.MAIPAI_TEST_DOOR = "1";
  video.catalogFields = ["job","audience","part","description","shape","level","seconds","start_picture","end_picture","styles","seed","inputs","dialogue","intent","quiet_seconds","quiet_max_wait_seconds","wait","operation","at_seconds","take_of","look","sound","brief","style_strength","conditioning","loop","inputs.role.identity"];
  video.ltx25 = "ready"; video.silent = false; __setVideoPollMsForTests(20);
  __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "ready" }));
});
afterEach(() => { __setVideoBriefRunnerForTests(null); video.restore(); __setVideoPollMsForTests(null); __setVideoStatusForTests(undefined); delete process.env.MAIPAI_TEST_DOOR; });

function person(role: "owner" | "teen" | "child" = "owner"): PersonRow {
  const now = new Date().toISOString(); const id = `person-briefvideo${role}`;
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
}

function state(actor: PersonRow): TurnState {
  const conv = resolveOrCreateConversation(actor, "chat", undefined, { temporary: false }); if (!conv.ok) throw new Error(`no conversation: ${JSON.stringify(conv)}`);
  const turnId = newConversationTurnId();
  logTurn(actor, "chat", "make a dog video", { reply: { text: "On its way." }, source: "plugin", plugin_id: "generate_video", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conv.value.id, turn_id: turnId });
  return { actor, surface: "chat", turnId, conversationId: conv.value.id, temporary: true, planBasis: { surfaceClass: "written" }, utterance: "make a dog video", persona: null, crisis: false } as unknown as TurnState;
}
function validBrief() {
  const value = emptyBrief({ surface: "video", words: "a dog", lane: "general" }); value.readable.text = "A dog in window light.";
  value.light.source = field("window light", "model"); value.sound.ambience = field("a quiet breeze", "model"); value.sound.music = "none"; return value;
}
function run(actor: PersonRow, args: Record<string, unknown>, filmShot?: { look?: string; sound?: string; dialogue?: Array<{ speaker: string; text: string }> }) {
  return runGenerateVideo({ state: state(actor), args, callId: "brief", spoken: false, audience: { ...makeAudienceOf(actor), band: "adult", surface: "chat", surfaceClass: "written", spoken: false } as never, ...(filmShot ? { filmShot } : {}) });
}

test("passes a parsed brief to the adult generic clip door", async () => {
  const value = validBrief(); const actor = person(); const outcome = await run(actor, { prompt: "a dog", brief: value });
  expect(outcome).toMatchObject({ status: "succeeded", result: { data: { videoJobId: expect.any(String) } } });
  await until(() => video.makeRequests.length === 1);
  expect(video.makeRequests[0]).toMatchObject({ brief: renderBriefOf(value), sound: soundSentenceOf(value), description: "a dog", audience: "adult", job: "clip", shape: "landscape", level: "standard", seconds: 5, seed: expect.any(Number), wait: 0 });
  expect(video.makeRequests[0]).not.toHaveProperty("dialogue");
});

test("a thin call reaches the generic door with a structured brief", async () => {
  const actor = person(); await run(actor, { prompt: "a dog", seed: 7 }); await until(() => video.makeRequests.length === 1);
  const golden = video.makeRequests[0];
  expect(golden).toMatchObject({ job: "clip", audience: "adult", description: "a dog", shape: "landscape", level: "standard", seconds: expect.any(Number), seed: 7, wait: 0, brief: expect.any(Object) });
});

test("a rich prompt passes through unchanged", async () => {
  const rich = "A golden retriever runs along a beach at sunset, in warm light, wide tracking camera, cinematic watercolor style";
  await run(person(), { prompt: rich }); await until(() => video.makeRequests.length === 1);
  expect(video.makeRequests[0]).toMatchObject({ description: rich });
  expect(video.makeRequests[0]).not.toHaveProperty("brief");
});

test("a catalog without brief still uses the generic door and omits brief and sound", async () => {
  video.catalogFields = ["job", "audience", "description", "shape", "level", "seconds", "seed", "wait"];
  await run(person(), { prompt: "a dog", brief: validBrief() }); await until(() => video.makeRequests.length === 1);
  expect(video.makeRequests).toHaveLength(1); expect(video.submitted).toHaveLength(1);
  expect(video.makeRequests[0]).not.toHaveProperty("brief"); expect(video.makeRequests[0]).not.toHaveProperty("sound");
});

test("a teen or child brief never reaches the old door body", async () => {
  for (const role of ["teen", "child"] as const) {
    const actor = person(role); await run(actor, { prompt: "a dog", brief: validBrief() });
    await until(() => video.submitted.length === (role === "teen" ? 1 : 2));
    expect(video.submitted.at(-1)).not.toHaveProperty("brief");
  }
});

test("a film shot sound line wins over brief sound on the Stack request", async () => {
  const value = validBrief();
  const actor = person();
  await run(actor, { prompt: "a dog", brief: value }, { sound: "A train passes nearby." }); await until(() => video.makeRequests.length === 1);
  expect(video.makeRequests[0]).toHaveProperty("sound", "A train passes nearby.");
  expect(video.makeRequests[0]).toHaveProperty("brief", renderBriefOf(value));
});
