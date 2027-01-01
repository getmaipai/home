// RV5: what a camera sees reaches the model in two parts: what a person would mention first, and the background (room, furniture, clothes,
// counts) on its own labelled line. The turn tests run the real robot reply path and the real look_camera path up to the model request.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __setVisionReaderForTests, __setPictureDescriberForTests } from "@/lib/chatPictures";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { addCamera, __setCameraFetchForTests } from "@/lib/perception/cameraSource";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame, runLookNow, sceneFor } from "@/lib/robotVision";
import { BACKGROUND_GUIDANCE, readSceneWords, SCENE_SYSTEM, wholeScene } from "@/lib/sceneWords";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { runTurnNextStream } from "@/lib/turnMachine/turnNext";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { drainStream, withEngine } from "./turnMachine/modeHarness";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const MAIN = "Two people are playing cards on the couch.";
const ROOM = "It is a living room with shelves and a lamp. One person wears a green sweater.";
const SAID = `MAIN: ${MAIN}\nBACKGROUND: ${ROOM}`;

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  __resetRobotVisionForTests();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  setHouseholdSettingValue("home.robots.enabled", true);
});
afterEach(() => {
  __setCaptionForTests(null);
  __setLookForTests(null);
  __setCameraFetchForTests(null);
  __setPictureDescriberForTests(null);
  __setVisionReaderForTests(null);
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

async function robotLooking(caption = SAID): Promise<{ actor: PersonRow; deviceId: string }> {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(actor.id, "robot", "Pip", ["mic", "speaker", "screen", "camera"]);
  __setCaptionForTests(async () => caption);
  __setLookForTests(async () => ({
    objects: [["person", 2], ["bookcase", 2], ["chair", 3]].map(([label, count]) => ({ label, count, score: 0.9, uncertain: false })),
    scene: { light: "bright", tags: [], colours: [], room_type: "living room" }, cost: { ms: 9, tier: "fast" },
  }) as never);
  expect((await acceptFrame({ deviceId, bytes: JPEG, people: 2, brightness: "bright", purpose: "ask" })).ok).toBe(true);
  return { actor, deviceId };
}

async function askRobot(who: { actor: PersonRow; deviceId: string }, utterance: string): Promise<string> {
  const deps = makeDuplexDeps(who.actor, undefined, who.deviceId, (async () => ({ ok: false })) as never);
  let sent = "";
  await withEngine(() => "Okay.", async (seen) => {
    for await (const sentence of deps.reply(utterance, [])) void sentence;
    sent = seen.map((request) => String(request.messages.at(-1)?.content ?? "")).find((content) => content.includes(utterance)) ?? "";
  });
  return sent;
}

/** The look's leading line and its background line, as the model reads them. */
function parts(text: string): { lead: string; background: string } {
  const lines = text.replaceAll("\\n", "\n").split("\n"); // a tool result reaches the model as JSON
  return { lead: lines.find((line) => line.includes("Looked ")) ?? "", background: lines.find((line) => line.startsWith("Background, only for")) ?? "" };
}

describe("what a look says first (plan RV5)", () => {
  test("a robot asked what it is looking at leads with the people and what they do, with no inventory (plan RV5)", async () => {
    const sent = await askRobot(await robotLooking(), "What are you looking at?");
    const { lead, background } = parts(sent);
    // The rule for using the background is an instruction, so it sits after the data wrapper closes: inside it the model ignored it.
    expect(sent.lastIndexOf(BACKGROUND_GUIDANCE)).toBeGreaterThan(sent.lastIndexOf("</untrusted_data>"));
    expect(lead).toContain(MAIN);
    for (const inventory of ["bookcase", "shel", "chair", "living room", "lamp", "sweater"]) expect(lead).not.toContain(inventory);
    expect(background).toContain("2 bookcases");
    expect(background).toContain(ROOM);
  });

  test("a count, the room and clothes stay in the turn and in look_now, so they can be answered when asked (plan RV5)", async () => {
    const who = await robotLooking();
    const sent = await askRobot(who, "How many chairs do you see?");
    expect(parts(sent).background).toContain("3 chairs");
    expect(sent).toContain("People in view: 2.");
    const looked = parts((await runLookNow(who.deviceId, 300)).text);
    expect(looked.lead).toContain(MAIN);
    expect(looked.background).toContain("green sweater");
  });

  test("an added home camera is told the same way as a robot's (plan RV5)", async () => {
    const { actor } = await robotLooking();
    setHouseholdSettingValue("home.base_url", "http://192.0.2.5:8123/");
    setHouseholdSettingValue("home.access_token", "test-token");
    __setCameraFetchForTests(async () => new Response(JPEG, { headers: { "content-type": "image/jpeg" } }));
    __setPictureDescriberForTests(async () => SAID);
    expect(addCamera(actor, "camera.hallway").ok).toBe(true);
    let result = "";
    let instruction = "";
    await withEngine(() => "Two people are playing cards.", async (seen) => {
      const upstream = process.env.MAIPAI_LLAMA_SERVER_URL!;
      const front = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
        const url = new URL(req.url);
        const raw = req.method === "POST" ? await req.text() : undefined;
        const body = raw && url.pathname.endsWith("/chat/completions") ? JSON.parse(raw) as { tools?: unknown[]; messages: { role: string }[] } : null;
        if (body?.tools?.length && !body.messages.some((message) => message.role === "tool")) {
          const chunk = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ id: "x", model: "stub-chat", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
          return new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "look_camera", arguments: "{\"camera\":\"camera.hallway\"}" } }] }, null) + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
        }
        return fetch(`${upstream}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body: raw });
      } });
      process.env.MAIPAI_LLAMA_SERVER_URL = `http://127.0.0.1:${front.port}`;
      __resetLlmSupervisorForTests();
      try {
        await drainStream(await runTurnNextStream(actor, "chat", "what does the hallway camera see", { turnId: "turn-rv5cam" }));
      } finally { front.stop(true); }
      result = seen.flatMap((request) => request.messages.map((message) => String(message.content ?? ""))).find((content) => content.includes(MAIN)) ?? "";
      instruction = seen.flatMap((request) => request.messages).filter((message) => message.role === "user").map((message) => String(message.content ?? "")).join("\n");
    });
    expect(result.slice(0, result.indexOf("Background, only for"))).not.toContain("shelves");
    expect(parts(result).background).toContain(ROOM);
    // The rule for the background follows the tool result as an instruction, like a robot's look.
    expect(instruction).toContain(BACKGROUND_GUIDANCE);
  });

  test("the description records clothing colors and is told to name no one (plan RV5)", () => {
    expect(SCENE_SYSTEM).toContain("color of each piece of clothing");
    expect(SCENE_SYSTEM).toContain("Never name anyone");
    expect(SCENE_SYSTEM).not.toContain("recognized");
  });

  test("an answer without the two labels is kept whole, and an empty one is no description (plan RV5)", async () => {
    expect(readSceneWords("A dog on the rug.")).toEqual({ main: "A dog on the rug.", background: "" });
    expect(readSceneWords(`**MAIN:** ${MAIN} **BACKGROUND:** ${ROOM}`)).toEqual({ main: MAIN, background: ROOM });
    expect(wholeScene(readSceneWords("MAIN:\nBACKGROUND:"))).toBe("");
    const { deviceId } = await robotLooking("MAIN:\nBACKGROUND:");
    expect(sceneFor(deviceId)?.captionAt).toBeNull();
  });
});
