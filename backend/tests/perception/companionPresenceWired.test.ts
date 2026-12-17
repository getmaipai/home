// PERCEPT-31 wired into real chat turns: a companion whose manifest declares a presence block with interests puts one
// line about what it notices in a picture into the prompt of every turn that carries a picture, and nothing changes on
// a turn without one. The turns below run the real path (runTurnNextStream -> the context node -> the model node), so
// what is asserted is what the engine was actually sent.
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { rmSync } from "node:fs";
import sharp from "sharp";
import { resetDb } from "../reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { useDefaultScriptedStack } from "../stackFixture";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { runTurnNextStream } from "@/lib/turnMachine/turnNext";
import { __setChatPictureCapabilityForTests } from "@/lib/chatPictures";
import { storeFile } from "@/lib/attachments";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { loadManifestOnly } from "@/lib/plugins";
import { createHouseholdCompanion, householdCompanionFolder, setHouseholdCompanionAudience, setHouseholdCompanionStatus } from "@/lib/householdCompanions";
import { __reloadPersonasForTests, DEFAULT_PERSONA } from "@/lib/persona";
import { pictureInterestsNote } from "@/lib/perception/companionPresence";
import { LOOK_QUESTION_NOTE } from "@/lib/perception/lookQuestion";
import { drainStream, withEngine } from "../turnMachine/modeHarness";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

let people: BenchPeople;
const made: string[] = [];
const ON = { imageParts: true, pictureTokensMax: 2560 } as const;

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  setHouseholdSettingValue("chat.search_assist", "off");
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});

afterEach(() => {
  __setChatPictureCapabilityForTests(null);
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
  for (const id of made.splice(0)) rmSync(householdCompanionFolder(id)!, { recursive: true, force: true });
  __reloadPersonasForTests();
});

/** A companion package with a presence block, made at home and picked as this person's own. */
function companionWithPresence(name: string, interests?: readonly string[]) {
  const source = loadManifestOnly("rivet");
  if (!source.ok || !source.value.companion) throw new Error("the rivet fixture is unavailable");
  const presence = { attention: { mode: "viewing" as const, pace: "calm" as const }, remarks: "rare" as const, helps: "readily" as const, ...(interests ? { interests: [...interests] } : {}) };
  const created = createHouseholdCompanion({ ...source.value.companion, display_name: name, presence }, { display_name: "Sage", person_id: people.owner.id }, "all");
  if (!created.ok) throw new Error(created.error);
  made.push(created.value.id);
  setHouseholdCompanionAudience(created.value.id, "all", { display_name: "Sage" });
  setHouseholdCompanionStatus(created.value.id, "ready");
  __reloadPersonasForTests();
  const picked = setValue(people.owner, `person:${people.owner.id}`, "persona.active_id", created.value.id);
  if (!picked.ok) throw new Error(picked.error);
  return created.value.id;
}

/** One picture stored for a conversation, as the upload route stores it. */
async function storedPicture(conversationId: string) {
  const bytes = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 140, b: 90 } } }).jpeg().toBuffer());
  const stored = storeFile(people.owner, { conversationId, turnId: null, mediaType: "image/jpeg", bytes, name: "green-square.jpg" });
  if (!stored.ok) throw new Error(stored.error);
  return [{ id: stored.value.id, name: "green-square.jpg", width: 8, height: 8, media_type: "image/jpeg" }];
}

function promptText(request: ChatCompletionRequest): string {
  return request.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
}

describe("PERCEPT-31: the presence block reaches a picture turn", () => {
  test("pictureInterestsNote is null without a presence block and without declared interests", () => {
    expect(pictureInterestsNote(DEFAULT_PERSONA)).toBeNull();
    expect(pictureInterestsNote({ ...DEFAULT_PERSONA, presence: { attention: { mode: "company", pace: "normal" }, remarks: "some", helps: "quietly" } })).toBeNull();
    expect(pictureInterestsNote({ ...DEFAULT_PERSONA, presence: { attention: { mode: "find", pace: "lively" }, remarks: "none", helps: "readily", interests: [] } })).toBeNull();
    expect(pictureInterestsNote({ ...DEFAULT_PERSONA, presence: { attention: { mode: "watch", pace: "normal" }, remarks: "rare", helps: "readily", interests: ["shadows on the wall", "the corner by the window"] } }))
      .toBe("When you look at this picture, you notice: shadows on the wall, the corner by the window.");
  });

  test("a companion with declared interests puts its one line into the prompt of a picture turn", async () => {
    companionWithPresence("Marlow", ["shadows on the wall", "the corner by the window"]);
    __setChatPictureCapabilityForTests(ON);
    const conversation = resolveOrCreateConversation(people.owner, "chat");
    if (!conversation.ok) throw new Error(conversation.error);
    const images = await storedPicture(conversation.value.id);
    await withEngine(() => "Green, mostly.", async (seen) => {
      const { value } = await drainStream(await runTurnNextStream(people.owner, "chat", "what is in this?", { conversationId: conversation.value.id, turnId: "turn-presence01", images }));
      expect(value.reply.text).toBe("Green, mostly.");
      const prompt = promptText(seen.at(-1)!);
      expect(prompt).toContain("When you look at this picture, you notice: shadows on the wall, the corner by the window.");
      expect(prompt.split("When you look at this picture").length - 1).toBe(1);
      // PERCEPT-33: the ask-do-not-assert line rides with the same picture turn, once.
      expect(prompt.split(LOOK_QUESTION_NOTE).length - 1).toBe(1);
      expect(JSON.stringify(seen.at(-1)!.messages)).toContain("image_url");
    });
  });

  test("a companion with no presence block sends no such line on the same turn", async () => {
    const id = companionWithPresence("Nova");
    __setChatPictureCapabilityForTests(ON);
    const conversation = resolveOrCreateConversation(people.owner, "chat");
    if (!conversation.ok) throw new Error(conversation.error);
    const images = await storedPicture(conversation.value.id);
    await withEngine(() => "Green, mostly.", async (seen) => {
      await drainStream(await runTurnNextStream(people.owner, "chat", "what is in this?", { conversationId: conversation.value.id, turnId: "turn-presence02", images }));
      const prompt = promptText(seen.at(-1)!);
      expect(prompt).not.toContain("When you look at this picture");
      expect(JSON.stringify(seen.at(-1)!.messages)).toContain("image_url");
    });
    // The same companion, picked again after its manifest gained interests, does send the line.
    // A second companion whose manifest declares interests, mentioned for one turn in the same conversation.
    const rivet = loadManifestOnly("rivet");
    if (!rivet.ok || !rivet.value.companion) throw new Error("the rivet fixture is unavailable");
    const keen = createHouseholdCompanion({ ...rivet.value.companion, display_name: "Keen", presence: { attention: { mode: "viewing", pace: "calm" }, remarks: "rare", helps: "readily", interests: ["the grain of wood"] } }, { display_name: "Sage", person_id: people.owner.id }, "all");
    if (!keen.ok) throw new Error(keen.error);
    made.push(keen.value.id);
    setHouseholdCompanionAudience(keen.value.id, "all", { display_name: "Sage" });
    setHouseholdCompanionStatus(keen.value.id, "ready");
    __reloadPersonasForTests();
    expect(id.startsWith("hc-nova")).toBe(true);
    await withEngine(() => "Green, mostly.", async (seen) => {
      const more = await storedPicture(conversation.value.id);
      await drainStream(await runTurnNextStream(people.owner, "chat", "and this one?", { conversationId: conversation.value.id, turnId: "turn-presence03", images: more, mentionCompanionId: keen.value.id }));
      expect(promptText(seen.at(-1)!)).toContain("When you look at this picture, you notice: the grain of wood.");
    });
  });

  test("a turn with no picture carries no presence line even for a companion that declares interests", async () => {
    companionWithPresence("Riff", ["dust in the light"]);
    __setChatPictureCapabilityForTests(ON);
    await withEngine(() => "Hello.", async (seen) => {
      await drainStream(await runTurnNextStream(people.owner, "chat", "hello there", {}));
      expect(promptText(seen.at(-1)!)).not.toContain("When you look at this picture");
      expect(promptText(seen.at(-1)!)).not.toContain(LOOK_QUESTION_NOTE);
    });
  });
});