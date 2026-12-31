// PERCEPT-44 wired into real chat turns: `look_camera` with a move argument turns the camera through Home Assistant's onvif.ptz service first and
// then takes one picture, while a camera that cannot turn says why and nothing is photographed. The turns below run the real path (runTurnNextStream
// -> the tool node -> the phrasing round) against a fake Home Assistant, so what is asserted is the calls the hub actually received.
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { useDefaultScriptedStack } from "../stackFixture";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNextStream } from "@/lib/turnMachine/turnNext";
import { addCamera, __setCameraFetchForTests } from "@/lib/perception/cameraSource";
import { drainStream, withEngine } from "../turnMachine/modeHarness";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
let people: BenchPeople;
let asked: { url: string; method: string; body: unknown }[] = [];
let status = 200;

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  setHouseholdSettingValue("chat.search_assist", "off");
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  setHouseholdSettingValue("home.base_url", "http://192.0.2.5:8123/");
  setHouseholdSettingValue("home.access_token", "test-token");
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  people = createBenchPeople();
  asked = [];
  status = 200;
  __setCameraFetchForTests(async (url, init) => {
    asked.push({ url, method: init?.method ?? "GET", body: JSON.parse(String(init?.body ?? "null")) });
    return url.includes("/api/services/") ? new Response("[]", { status }) : new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
  });
});

afterEach(() => {
  __setCameraFetchForTests(null);
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

/** Runs one turn inside the shared scripted engine, with the first tool-bearing round answered by a look_camera call
 * (the streaming shape tests/turnMachine/refusedCallKeepsText.test.ts uses) and every other round passed to the engine. */
async function lookTurn(text: string, args: Record<string, unknown>, turnId: string) {
  return withEngine(() => "The porch light is off.", async () => {
    const upstream = process.env.MAIPAI_LLAMA_SERVER_URL!;
    const encoder = new TextEncoder();
    const line = (choice: unknown) => encoder.encode(`data: ${JSON.stringify({ id: "x", model: "stub-chat", choices: [choice] })}\n\n`);
    const front = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const raw = req.method === "POST" ? await req.text() : undefined;
        if (raw && url.pathname.endsWith("/chat/completions")) {
          const body = JSON.parse(raw) as ChatCompletionRequest;
          if ((body.tools?.length ?? 0) > 0 && !body.messages.some((m) => m.role === "tool")) {
            const chunks = [
              line({ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }),
              line({ index: 0, delta: { tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "look_camera" } }] }, finish_reason: null }),
              line({ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }, finish_reason: null }),
              line({ index: 0, delta: {}, finish_reason: "tool_calls" }),
              encoder.encode("data: [DONE]\n\n"),
            ];
            return new Response(new ReadableStream({ start(controller) { chunks.forEach((chunk) => controller.enqueue(chunk)); controller.close(); } }), { headers: { "content-type": "text/event-stream" } });
          }
        }
        return fetch(`${upstream}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body: raw });
      },
    });
    process.env.MAIPAI_LLAMA_SERVER_URL = `http://127.0.0.1:${front.port}`;
    __resetLlmSupervisorForTests();
    try {
      return await drainStream(await runTurnNextStream(people.owner, "chat", text, { turnId }));
    } finally {
      front.stop(true);
    }
  });
}

describe("PERCEPT-44: a look_camera turn moves the camera before it looks", () => {
  test("an adult asking for a move turns the camera through onvif.ptz and then takes a picture", async () => {
    expect(addCamera(people.owner, "camera.hallway").ok).toBe(true);
    const { value } = await lookTurn("look left through the hallway camera", { camera: "camera.hallway", move: "left" }, "turn-ptz01");
    expect(value.reply.text).toBe("The porch light is off.");
    expect(asked).toEqual([
      { url: "http://192.0.2.5:8123/api/services/onvif/ptz", method: "POST", body: { entity_id: "camera.hallway", pan: "LEFT", move_mode: "RelativeMove" } },
      { url: "http://192.0.2.5:8123/api/camera_proxy/camera.hallway", method: "GET", body: null },
    ]);
  });

  test("a camera that cannot turn takes no picture", async () => {
    expect(addCamera(people.owner, "camera.hallway").ok).toBe(true);
    status = 400;
    const { value } = await lookTurn("tilt the hallway camera up", { camera: "camera.hallway", move: "up" }, "turn-ptz02");
    expect(value.reply.text).toBe("The porch light is off.");
    expect(asked).toEqual([{ url: "http://192.0.2.5:8123/api/services/onvif/ptz", method: "POST", body: { entity_id: "camera.hallway", tilt: "UP", move_mode: "RelativeMove" } }]);
  });

  test("a look with no move only takes a picture", async () => {
    expect(addCamera(people.owner, "camera.hallway").ok).toBe(true);
    await lookTurn("what does the hallway camera see", { camera: "camera.hallway" }, "turn-ptz03");
    expect(asked.map((entry) => entry.url)).toEqual(["http://192.0.2.5:8123/api/camera_proxy/camera.hallway"]);
  });
});
// SHB-04: one question, every camera in an area, through the real turn path against a fake Home Assistant.
describe("SHB-04: a look_camera turn with an area looks through every camera there", () => {
  test("an adult asking about the driveway gets one picture from each driveway camera and none from the patio", async () => {
    const { __setHouseRegistryCacheDepsForTests, clearHouseRegistry, loadHouseRegistries } = await import("@/lib/house/cache");
    const { __setPictureDescriberForTests } = await import("@/lib/chatPictures");
    clearHouseRegistry();
    const rows = ["street", "gate", "patio"].map((name) => ({ id: `camera.${name}`, name: name.charAt(0).toUpperCase() + name.slice(1), state: "idle", area: name === "patio" ? "yard" : "drive", dc: "", rgb: [], bri: 0, ents: [] }));
    __setHouseRegistryCacheDepsForTests({ read: (key) => (key === "home.base_url" ? "http://192.168.1.20:8123" : "test-token"), fetch: async (_url, init) => new Response(JSON.parse(String(init.body)).template.includes("states") ? JSON.stringify(rows) : JSON.stringify([{ id: "drive", name: "Driveway" }, { id: "yard", name: "Back Yard" }])) });
    expect((await loadHouseRegistries()).ok).toBe(true);
    __setPictureDescriberForTests(async () => "A white car is parked.");
    for (const name of ["street", "gate", "patio"]) expect(addCamera(people.owner, `camera.${name}`).ok).toBe(true);
    try {
      const { value } = await lookTurn("is anyone in the driveway", { area: "driveway" }, "turn-area01");
      expect(value.reply.text).toBe("The porch light is off.");
      expect(asked.map((call) => call.url).sort()).toEqual(["http://192.0.2.5:8123/api/camera_proxy/camera.gate", "http://192.0.2.5:8123/api/camera_proxy/camera.street"]);
    } finally { __setPictureDescriberForTests(null); clearHouseRegistry(); }
  });
});

// SHB-06: an adult asks in chat to be told when a car arrives; the request becomes their own rule through the real turn path.
describe("SHB-06: a look_camera turn with an alert makes the asker's own alert", () => {
  test("the rule is saved for the asker, watching the place's Frigate cameras", async () => {
    const { __setFrigateCamerasForTests, __resetFrigateCamerasForTests } = await import("@/lib/perception/frigateCameras");
    const { listCameraAlertRules } = await import("@/lib/perception/cameraAlertStore");
    __setFrigateCamerasForTests(["driveway_street", "driveway_gate", "patio"]);
    expect(addCamera(people.owner, "camera.hallway").ok).toBe(true);
    try {
      await lookTurn("tell me when a car pulls into the driveway", { alert: "car", area: "driveway" }, "turn-alert01");
      expect(listCameraAlertRules()).toMatchObject([{ owner: people.owner.id, recipients: [people.owner.id], cameras: ["source-frigate-driveway-gate", "source-frigate-driveway-street"], wording: "car_entered", channels: ["in_app"] }]);
      expect(asked).toEqual([]);
    } finally { __resetFrigateCamerasForTests(); }
  });
});
