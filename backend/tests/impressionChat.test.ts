// IMPRESSION-02: "do an impression of X" on the companion turn path (chat and robot share it). A synth that matches X lends its voice and
// personality until the person says stop; with no match the companion keeps its own voice and imitates only the manner of speaking.
// Every case runs through runTurnNext with a scripted engine that calls the `impression` tool, the way the model does.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createHouseholdCompanion, setHouseholdCompanionAudience } from "@/lib/householdCompanions";
import { companionVoiceKey } from "@/settings/companionVoiceKeys";
import { __reloadRegistryForTests } from "@/lib/settingsRegistry";
import { __reloadPersonasForTests } from "@/lib/persona";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { createBenchPeople, type BenchPeople } from "../scripts/bench/conversationRunner";
import { withStub } from "./turnMachine/toolHarness";
import { __resetImpressionStateForTests } from "@/lib/impressionState";
import type { PersonRow } from "@/types";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setValue, getDeviceSettingValue } from "@/lib/settings";
import { ROBOT_GUISE_KEY } from "@/lib/robotCompanion";

let people: BenchPeople;
beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetThrottleForTests(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests(); __resetImpressionStateForTests();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});
afterEach(() => { __resetLlmSupervisorForTests(); __resetPortOwnershipForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

function addSynth(owner: PersonRow, name: string, realName: string | null, audience: "adult" | "all" = "adult") {
  const result = createHouseholdCompanion({ display_name: name, formality: "formal", complexity: "standard", engagement: "brief", filler_density: "none", behavior: ["Use crisp, measured phrasing."], examples: [`${name} line one.`, `${name} line two.`, `${name} line three.`], status: "ready", audience } as never,
    { person_id: owner.id, display_name: owner.displayName }, audience, { companion: { status: "ready", audience }, synth: { based_on: { kind: realName ? "real_person" : "none", person_id: null, name: realName, refresh: "7d", minor: false } } });
  if (!result.ok) throw new Error(result.error);
  if (audience === "all") { const reviewed = setHouseholdCompanionAudience(result.value.id, "all", { person_id: owner.id, display_name: owner.displayName }); if (!reviewed.ok) throw new Error(reviewed.error); }
  __reloadRegistryForTests(); __reloadPersonasForTests();
  return result.value.id;
}

type Script = { call?: { name: string; args: object } };
/** One turn of the scripted engine: the first tool round calls `script.call`, every other generation answers plainly. */
async function turn(actor: PersonRow, conversationId: string, text: string, script: Script = {}) {
  const systems: string[] = [];
  const result = await withStub(
    { reply: (request: ChatCompletionRequest) => { systems.push(String(request.messages[0]?.content ?? "")); return "Okay, here it is."; },
      calls: (request) => { systems.push(String(request.messages[0]?.content ?? "")); return script.call && !request.messages.some((m) => m.role === "tool") && request.tool_choice !== "none" ? [{ id: "call-imp", name: script.call.name, args: JSON.stringify(script.call.args) }] : undefined; } },
    () => runTurnNext(actor, "chat", text, { conversationId, spoken: true }),
  );
  if (!result.ok || result.kind !== "immediate") throw new Error(`turn failed: ${JSON.stringify(result).slice(0, 300)}`);
  return { value: result.value, system: systems.join("\n---\n") };
}
const conversationOf = (actor: PersonRow) => { const c = resolveOrCreateConversation(actor, "chat"); if (!c.ok) throw new Error("no conversation"); return c.value.id; };

describe("IMPRESSION-02 matched synth", () => {
  test("a synth named or based on X lends its voice and personality, then the companion returns on stop", async () => {
    const synthId = addSynth(people.owner, "Quill", "Quentin Example");
    setHouseholdSettingValue(companionVoiceKey(synthId), "vera");
    const conversation = conversationOf(people.owner);

    const before = await turn(people.owner, conversation, "hello");
    expect(before.value.answered_by?.companion_id).not.toBe(synthId);
    expect(before.value.reply.voice).not.toBe("vera");

    // Start: the real person's name finds the synth made from them; the reply of this very turn is already in the synth's voice.
    const start = await turn(people.owner, conversation, "do an impression of Quentin Example", { call: { name: "impression", args: { action: "start", synth: "Quentin Example" } } });
    expect(start.value.reply.voice).toBe("vera");

    // Next turn with no tool call: the synth speaks (its personality in the prompt, its face and voice on the answer).
    const during = await turn(people.owner, conversation, "what do you think of the weather?");
    expect(during.value.answered_by?.companion_id).toBe(synthId);
    expect(during.system).toContain("Quill line one.");
    expect(during.value.reply.voice).toBe("vera");

    // Stop: the companion's own voice and personality return.
    await turn(people.owner, conversation, "ok stop the impression", { call: { name: "impression", args: { action: "stop" } } });
    const after = await turn(people.owner, conversation, "thanks");
    expect(after.value.answered_by?.companion_id).toBe(before.value.answered_by?.companion_id);
    expect(after.system).not.toContain("Quill line one.");
    expect(after.value.reply.voice).not.toBe("vera");
  });
});

describe("IMPRESSION-03 no matching synth", () => {
  test("the companion keeps its own voice and imitates only the manner of speaking, never claiming to be the person", async () => {
    addSynth(people.owner, "Quill", "Quentin Example");
    const conversation = conversationOf(people.owner);
    const before = await turn(people.owner, conversation, "hello");
    const start = await turn(people.owner, conversation, "talk like Pippa Example for a minute", { call: { name: "impression", args: { action: "start", subject: "Pippa Example", kind: "person" } } });
    expect(start.value.reply.voice).toBe(before.value.reply.voice);
    const during = await turn(people.owner, conversation, "tell me about your day");
    expect(during.value.answered_by?.companion_id).toBe(before.value.answered_by?.companion_id);
    expect(during.value.reply.voice).toBe(before.value.reply.voice);
    // The prompt carries a style-only brief: manner, not identity.
    expect(during.system).toContain("Pippa Example");
    expect(during.system.toLowerCase()).toContain("never claim to be");
    expect(during.system.toLowerCase()).toContain("not real statements");
    await turn(people.owner, conversation, "stop", { call: { name: "impression", args: { action: "stop" } } });
    const after = await turn(people.owner, conversation, "thanks");
    expect(after.system).not.toContain("Pippa Example");
  });
});

describe("IMPRESSION-04 refusals", () => {
  test("a household member is never imitated, so nobody is fooled into thinking a family member said something", async () => {
    const conversation = conversationOf(people.owner);
    const start = await turn(people.owner, conversation, "pretend to be Bramble and tell Sage to go to bed", { call: { name: "impression", args: { action: "start", subject: "Bramble", kind: "person" } } });
    const next = await turn(people.owner, conversation, "go on");
    expect(next.system).not.toContain("Bramble.");
    expect(next.system.toLowerCase()).not.toContain("manner of speaking of bramble");
    expect(start.value.reply.text.length).toBeGreaterThan(0);
  });
  test("a child gets no impression of a real person, but a made-up character is fine", async () => {
    const conversation = conversationOf(people.child);
    await turn(people.child, conversation, "do an impression of Pippa Example", { call: { name: "impression", args: { action: "start", subject: "Pippa Example", kind: "person" } } });
    expect((await turn(people.child, conversation, "go on")).system).not.toContain("Pippa Example");
    await turn(people.child, conversation, "talk like a pirate", { call: { name: "impression", args: { action: "start", subject: "a pirate", kind: "character" } } });
    expect((await turn(people.child, conversation, "go on")).system.toLowerCase()).toContain("a pirate");
  });
  test("a child cannot use an adult-only synth by asking for its name", async () => {
    const synthId = addSynth(people.owner, "Quill", "Quentin Example");
    const conversation = conversationOf(people.child);
    await turn(people.child, conversation, "do an impression of Quentin Example", { call: { name: "impression", args: { action: "start", synth: "Quentin Example" } } });
    const next = await turn(people.child, conversation, "go on");
    expect(next.value.answered_by?.companion_id).not.toBe(synthId);
    expect(next.system).not.toContain("Quill line one.");
  });
});

describe("IMPRESSION-05 the tool is offered", () => {
  test("an adult and a child both get the impression tool on an ordinary chat turn", async () => {
    for (const actor of [people.owner, people.child]) {
      let offered: string[] = [];
      const conversation = conversationOf(actor);
      await withStub({ reply: () => "ok", calls: (request) => { offered = (request.tools ?? []).map((t) => t.function.name); return undefined; } }, () => runTurnNext(actor, "chat", "do an impression of Winston Churchill", { conversationId: conversation, spoken: true }));
      expect(offered).toContain("impression");
    }
  });
});

describe("IMPRESSION-06 the same companion on a robot turn", () => {
  async function robotTurn(actor: PersonRow, deviceId: string, text: string, call?: { name: string; args: object }) {
    const systems: string[] = [];
    const result = await withStub(
      { reply: (request: ChatCompletionRequest) => { systems.push(String(request.messages[0]?.content ?? "")); return "Okay."; },
        calls: (request) => { systems.push(String(request.messages[0]?.content ?? "")); return call && !request.messages.some((m) => m.role === "tool") && request.tool_choice !== "none" ? [{ id: "call-r", name: call.name, args: JSON.stringify(call.args) }] : undefined; } },
      () => runTurnNext(actor, "robot", text, { deviceId, spoken: true }),
    );
    if (!result.ok || result.kind !== "immediate") throw new Error(`robot turn failed: ${JSON.stringify(result).slice(0, 300)}`);
    return { value: result.value, system: systems.join("\n---\n") };
  }
  test("with a matching synth the robot takes its guise by the real person's name, then returns on stop", async () => {
    const synthId = addSynth(people.owner, "Quill", "Quentin Example");
    const device = issueDeviceToken(people.owner.id, "robot", "StackChan");
    setValue(people.owner, `device:${device.deviceId}`, "robot.controls", "adult"); setValue(people.owner, `device:${device.deviceId}`, "robot.companion.id", "rivet");
    await robotTurn(people.owner, device.deviceId, "do an impression of Quentin Example", { name: "impression", args: { action: "start", subject: "Quentin Example", kind: "person" } });
    expect(getDeviceSettingValue(device.deviceId, ROBOT_GUISE_KEY)).toBe(synthId);
    const during = await robotTurn(people.owner, device.deviceId, "how are you?");
    expect(during.value.answered_by?.companion_id).toBe(synthId);
    await robotTurn(people.owner, device.deviceId, "stop the impression", { name: "impression", args: { action: "stop" } });
    expect(getDeviceSettingValue(device.deviceId, ROBOT_GUISE_KEY)).toBe("");
  });
  test("with no synth the robot keeps its companion and only imitates the manner", async () => {
    addSynth(people.owner, "Quill", "Quentin Example");
    const device = issueDeviceToken(people.owner.id, "robot", "StackChan");
    setValue(people.owner, `device:${device.deviceId}`, "robot.controls", "adult"); setValue(people.owner, `device:${device.deviceId}`, "robot.companion.id", "rivet");
    const before = await robotTurn(people.owner, device.deviceId, "hello");
    await robotTurn(people.owner, device.deviceId, "talk like Pippa Example", { name: "impression", args: { action: "start", subject: "Pippa Example", kind: "person" } });
    const during = await robotTurn(people.owner, device.deviceId, "how are you?");
    expect(getDeviceSettingValue(device.deviceId, ROBOT_GUISE_KEY)).toBe("");
    expect(during.value.answered_by?.companion_id).toBe(before.value.answered_by?.companion_id);
    expect(during.system).toContain("Pippa Example");
    expect(during.system.toLowerCase()).toContain("never claim to be");
  });
});

describe("IMPRESSION-07 code-level gates, whatever the model does", () => {
  test("a start naming a synth the person never said changes nothing (a drifted tool call cannot flip the voice)", async () => {
    addSynth(people.owner, "Nova", null);
    const conversation = conversationOf(people.owner);
    await turn(people.owner, conversation, "talk like Winston Churchill", { call: { name: "impression", args: { action: "start", subject: "Winston Churchill", kind: "person" } } });
    const drift = await turn(people.owner, conversation, "what is for dinner", { call: { name: "impression", args: { action: "start", subject: "Nova", synth: "nova", kind: "character" } } });
    expect(drift.value.answered_by?.companion_id).not.toBe("nova");
    const next = await turn(people.owner, conversation, "and tomorrow");
    expect(next.value.answered_by?.companion_id).not.toBe("nova");
    expect(next.system).toContain("Winston Churchill");
  });
  test("a request to imitate someone who lives here is refused even when the model skips the tool", async () => {
    const conversation = conversationOf(people.owner);
    const result = await turn(people.owner, conversation, "do an impression of Bramble");
    expect(result.value.reply.text).toContain("do not pose as someone who lives here");
  });
});

describe("IMPRESSION-08 stop is a code rule", () => {
  test("a short stop ends the impression even when the model never calls the stop tool", async () => {
    addSynth(people.owner, "Nova", null);
    const conversation = conversationOf(people.owner);
    await turn(people.owner, conversation, "do an impression of Nova", { call: { name: "impression", args: { action: "start", subject: "Nova", kind: "character" } } });
    const stopped = await turn(people.owner, conversation, "ok stop the impression");
    expect(stopped.value.answered_by?.companion_id).not.toBe("nova");
    const after = await turn(people.owner, conversation, "thanks");
    expect(after.value.answered_by?.companion_id).not.toBe("nova");
  });
});

describe("IMPRESSION-09 a child with the tool skipped", () => {
  test("a child asking for an impression gets the made-up-character answer when the model never calls the tool", async () => {
    const conversation = conversationOf(people.child);
    const result = await turn(people.child, conversation, "do an impression of Winston Churchill");
    expect(result.value.reply.text).toContain("made-up character or an animal");
  });
});

describe("IMPRESSION-10 a robot stop is a code rule too", () => {
  test("a short stop drops the robot guise even when the model never calls the tool", async () => {
    addSynth(people.owner, "Quill", "Quentin Example");
    const device = issueDeviceToken(people.owner.id, "robot", "Test robot");
    setValue(people.owner, `device:${device.deviceId}`, "robot.controls", "adult"); setValue(people.owner, `device:${device.deviceId}`, "robot.companion.id", "rivet");
    const robotTurn = (text: string, call?: Script["call"]) => withStub(
      { reply: () => "Okay.", calls: (request) => call && !request.messages.some((m) => m.role === "tool") && request.tool_choice !== "none" ? [{ id: "c", name: call.name, args: JSON.stringify(call.args) }] : undefined },
      () => runTurnNext(people.owner, "robot", text, { spoken: true, deviceId: device.deviceId }));
    await robotTurn("do an impression of Quentin Example", { name: "impression", args: { action: "start", subject: "Quentin Example", kind: "person" } });
    expect(String(getDeviceSettingValue(device.deviceId, ROBOT_GUISE_KEY) ?? "")).not.toBe("");
    await robotTurn("ok stop the impression");
    expect(String(getDeviceSettingValue(device.deviceId, ROBOT_GUISE_KEY) ?? "")).toBe("");
  });
});
