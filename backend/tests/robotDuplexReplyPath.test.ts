// COMPANION-PROMPT-01: what the robot's own entry (the duplex reply in duplexDeps.ts) really does with the two fixes made on the voice-stream path.
// The robot says what runTurnNextStream gives it, sentence by sentence. It has no quick-reaction lane (that lane is routes/turn.ts, for the web and phone voice),
// so an echo filter has nothing to filter there and must never hold the first sentence; the Clock gate is in the turn machine, so it does apply.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { __resetQuickReactionForTests, __setQuickReactionRunnerForTests } from "@/lib/quickReaction";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { QUICK_REACTION_KEY } from "@/settings/robotQuickReactionKeys";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { useDefaultScriptedStack } from "./stackFixture";
import { withEngine } from "./turnMachine/modeHarness";

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});
afterEach(() => {
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  __resetQuickReactionForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

async function robot(): Promise<{ actor: PersonRow; deviceId: string }> {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(actor.id, "robot", "Pip");
  return { actor, deviceId };
}
async function say(who: { actor: PersonRow; deviceId: string }, utterance: string, engineReply: string, calls?: { quick: number }, quickOn = false): Promise<{ sentences: string[]; lastUser: string; requests: number }> {
  const { actor, deviceId } = who;
  if (quickOn) expect(setValue(actor, `device:${deviceId}`, QUICK_REACTION_KEY, true).ok).toBe(true);
  __setQuickReactionRunnerForTests((async () => { if (calls) calls.quick++; return { ok: true, text: "REACT: Oh no." }; }) as never);
  const deps = makeDuplexDeps(actor, undefined, deviceId, (async () => ({ ok: false })) as never);
  let lastUser = "";
  let requests = 0;
  const sentences: string[] = [];
  await withEngine(() => engineReply, async (seen) => {
    for await (const sentence of deps.reply(utterance, [])) sentences.push(sentence);
    requests = seen.length;
    lastUser = String(seen.at(-1)?.messages.at(-1)?.content ?? "");
  });
  return { sentences, lastUser, requests };
}

describe("the robot's own reply path", () => {
  test("a greeting and a statement of news reach the model with no Clock block, switch off or on", async () => {
    const who = await robot();
    for (const on of [false, true]) {
      setHouseholdSettingValue("chat.companion_prompt", on);
      for (const said of ["Good morning.", "I got the job!"]) {
        const out = await say(who, said, "Morning.");
        expect(out.requests).toBeGreaterThan(0);
        expect(out.lastUser).not.toContain("Clock:");
      }
    }
  });
  test("a question keeps its Clock block through the robot path with the generated prompt on", async () => {
    // With the switch off the old whole-prompt budget (prefix counted) leaves no room for the Clock on a robot question: that is today's behavior, not this gate's.
    setHouseholdSettingValue("chat.companion_prompt", true);
    const out = await say(await robot(), "What is the weather tomorrow?", "Fine.");
    expect(out.requests).toBeGreaterThan(0);
    expect(out.lastUser).toContain("Clock:");
    expect(out.lastUser).toContain("Today is ");
  });
  test("asking the day always carries the Clock block, even with the old budget (switch off)", async () => {
    setHouseholdSettingValue("chat.companion_prompt", false);
    const out = await say(await robot(), "Can you tell me what day it is today?", "Thursday.");
    expect(out.requests).toBeGreaterThan(0);
    expect(out.lastUser).toContain("Clock:");
    expect(out.lastUser).toContain("Today is ");
  });
  test("a plain question with no date in it still lets the Clock go when the old budget is over", async () => {
    setHouseholdSettingValue("chat.companion_prompt", false);
    const out = await say(await robot(), "What is the weather tomorrow?", "Fine.");
    expect(out.requests).toBeGreaterThan(0);
    expect(out.lastUser).not.toContain("Clock:");
  });
  test("the quick reaction is off by default: the robot says only its reply, whole, and the small model is never asked", async () => {
    const calls = { quick: 0 };
    const out = await say(await robot(), "My dog died.", "Oh no. I am so sorry. Tell me about him.", calls);
    expect(out.sentences.join(" ").replace(/\s+/g, " ").trim()).toBe("Oh no. I am so sorry. Tell me about him.");
    expect(calls.quick).toBe(0);
  });
  test("with robot.quick_reaction on, the reaction is spoken first and a reply that repeats it loses that first sentence", async () => {
    const calls = { quick: 0 };
    const out = await say(await robot(), "My dog died.", "Oh no. I am so sorry. Tell me about him.", calls, true);
    expect(calls.quick).toBe(1);
    expect(out.sentences[0]).toBe("Oh no.");
    expect(out.sentences.join(" ").replace(/\s+/g, " ").trim()).toBe("Oh no. I am so sorry. Tell me about him.");
    expect(out.sentences.filter((x) => /oh no/i.test(x)).length).toBe(1);
  });
  test("with it on, a reply that does not repeat the reaction is kept whole after the reaction", async () => {
    const kept = await say(await robot(), "I got the job!", "Congratulations. Tell me everything.", { quick: 0 }, true);
    expect(kept.sentences.join(" ").replace(/\s+/g, " ").trim()).toBe("Oh no. Congratulations. Tell me everything.");
  });
  test("the companion's favorites reach the model on the robot path, switch off and on", async () => {
    const who = await robot();
    for (const on of [false, true]) {
      setHouseholdSettingValue("chat.companion_prompt", on);
      const { actor, deviceId } = who;
      __setQuickReactionRunnerForTests((async () => ({ ok: true, text: "NONE" })) as never);
      const deps = makeDuplexDeps(actor, undefined, deviceId, (async () => ({ ok: false })) as never);
      let system = "";
      await withEngine(() => "Green, I guess.", async (seen) => {
        for await (const _ of deps.reply("What is your favorite color?", [])) void _;
        system = String(seen.at(-1)?.messages[0]?.content ?? "");
      });
      expect(system, `switch ${on}`).toMatch(/Your favorites never change: color [^,]+, animal [^,]+, food [^.]+\./);
    }
  });
});
