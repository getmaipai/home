import { beforeEach, describe, expect, test, spyOn } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import * as llm from "@/lib/llm";
import { SCENE_SYSTEM } from "@/lib/sceneWords";
import { __setChatPictureCapabilityForTests } from "@/lib/chatPictures";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { getDeviceSettingValue, setHouseholdSettingValue, setValue } from "@/lib/settings";
import {
  SCENE_TTL_MS, MIN_FRAME_INTERVAL_MS, SCENE_FRAME_INTERVAL_MS, RECAPTION_MIN_GAP_MS, CAPTION_STALE_MS, __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame, cleanCaption, robotVisionMode, forgetScene, askForPicture, noPictureLine, waitForFreshLook, sceneContextLine, robotSceneBlock, sceneFor,
} from "@/lib/robotVision";
import { startStackFixture } from "./stackFixture";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { acquireTurnLease, __resetTurnActivityForTests } from "@/lib/turnActivity";
import { contextToMessages } from "@/lib/turnMachine/messages";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const CAPTION = "A tidy living room with a sofa and one person standing near a window.";

beforeEach(() => {
  __setLookForTests(null);
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetRobotVisionForTests();
  __setCaptionForTests(async () => CAPTION);
});

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerRow = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(ownerRow.id, "robot", "StackChan", ["mic", "speaker", "screen", "camera"]);
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  return { owner, ownerRow, deviceId, robot };
}
const setVision = (row: PersonRow, deviceId: string, value: string) => expect(setValue(row, `device:${deviceId}`, "robot.vision", value).ok).toBe(true);

describe("robot.vision setting", () => {
  test("defaults to continual; on_demand and none are chosen per robot", async () => {
    const { ownerRow, deviceId } = await household();
    expect(robotVisionMode(deviceId)).toBe("continual");
    setVision(ownerRow, deviceId, "on_demand");
    expect(robotVisionMode(deviceId)).toBe("on_demand");
    setVision(ownerRow, deviceId, "none");
    expect(robotVisionMode(deviceId)).toBe("none");
  });
});

describe("robot.volume and robot.brightness", () => {
  test("defaults are 70 and 100 per robot, set by an admin, and refuse values outside the range", async () => {
    const { ownerRow, deviceId } = await household();
    const read = (key: string) => getDeviceSettingValue(deviceId, key);
    expect(read("robot.volume")).toBe(70);
    expect(read("robot.brightness")).toBe(100);
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.volume", 55).ok).toBe(true);
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.brightness", 40).ok).toBe(true);
    expect(read("robot.volume")).toBe(55);
    expect(read("robot.brightness")).toBe(40);
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.volume", 5).ok).toBe(false);
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.brightness", 101).ok).toBe(false);
  });
});

describe("the frame route", () => {
  test("a robot's picture is described, dropped, and the answer carries no description", async () => {
    const { robot, deviceId } = await household();
    const res = await robot.postBytes("/api/devices/me/vision?people=1&light=dim", JPEG, "image/jpeg");
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body).toEqual({ ok: true, expires_in_s: SCENE_TTL_MS / 1000, person: true });
    expect(JSON.stringify(body)).not.toContain("sofa");
    expect(sceneFor(deviceId)).toMatchObject({ caption: CAPTION, people: 1, brightness: "dim" });
  });

  test("a person's session, no session, and a bad type are refused; nothing is kept", async () => {
    const { owner, robot, deviceId } = await household();
    expect((await owner.postBytes("/api/devices/me/vision", JPEG, "image/jpeg")).status).toBeGreaterThanOrEqual(401);
    expect((await new TestClient().postBytes("/api/devices/me/vision", JPEG, "image/jpeg")).status).toBe(401);
    expect((await robot.postBytes("/api/devices/me/vision", new TextEncoder().encode("not a jpeg"), "image/jpeg")).status).toBe(415);
    expect(sceneFor(deviceId)).toBeNull();
  });

  test("none refuses every picture and keeps nothing; on_demand takes only an ask", async () => {
    const { ownerRow, robot, deviceId } = await household();
    setVision(ownerRow, deviceId, "none");
    expect((await robot.postBytes("/api/devices/me/vision", JPEG, "image/jpeg")).status).toBe(403);
    expect((await robot.postBytes("/api/devices/me/vision?purpose=ask", JPEG, "image/jpeg")).status).toBe(403);
    expect(sceneFor(deviceId)).toBeNull();
    setVision(ownerRow, deviceId, "on_demand");
    expect((await robot.postBytes("/api/devices/me/vision?purpose=scene", JPEG, "image/jpeg")).status).toBe(403);
    expect((await robot.postBytes("/api/devices/me/vision?purpose=ask", JPEG, "image/jpeg")).status).toBe(200);
    expect(sceneFor(deviceId)?.caption).toBe(CAPTION);
  });

  test("too big and too fast are refused", async () => {
    const { robot, deviceId } = await household();
    const big = new Uint8Array(600 * 1024); big[0] = 0xff; big[1] = 0xd8;
    expect((await robot.postBytes("/api/devices/me/vision", big, "image/jpeg")).status).toBe(413);
    expect((await robot.postBytes("/api/devices/me/vision", JPEG, "image/jpeg")).status).toBe(200);
    expect((await robot.postBytes("/api/devices/me/vision", JPEG, "image/jpeg")).status).toBe(429);
    expect(sceneFor(deviceId)).not.toBeNull();
  });

  test("no description or picture bytes reach the logs", async () => {
    const { robot } = await household();
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); }));
    try {
      await robot.postBytes("/api/devices/me/vision", JPEG, "image/jpeg");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(lines.join("\n")).not.toContain("sofa");
  });
});

describe("the scene is short-lived and only a robot turn reads it", () => {
  test("with no picture at all, the turn is told not to answer from the conversation", async () => {
    const { deviceId } = await household();
    expect(noPictureLine(deviceId, 3_000_000)).toContain("say you are still looking");
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "scene", now: 3_000_000 });
    expect(noPictureLine(deviceId, 3_000_000 + 5_000)).toBeNull();
  });
  test("a turn waits for the picture a just-woken robot is about to send, not the one from before", async () => {
    const { deviceId } = await household();
    await acceptFrame({ deviceId, bytes: JPEG, people: 0, brightness: "dark", purpose: "scene", now: Date.now() - 50_000 });
    expect(noPictureLine(deviceId)).toContain("say you are still looking");     // 50 s old: not what it sees now
    let answered = false;
    const waiting = waitForFreshLook(deviceId, 3_000).then(() => { answered = true; });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(answered).toBe(false);
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "ask" });
    await waiting;
    expect(noPictureLine(deviceId)).toBeNull();
  });
  test("an answer only uses a picture taken after the question", async () => {
    const { deviceId } = await household();
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "scene", now: 3_000_000 });
    expect(askForPicture(deviceId, 3_000_100)).toBe(true);
    expect(noPictureLine(deviceId, 3_000_200)).not.toBeNull();              // a tenth of a second before the question is still before it
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "ask", now: 3_000_500 });
    expect(noPictureLine(deviceId, 3_030_000)).toBeNull();                  // taken for this question, however long the reply takes
  });
  test("one robot's picture is never part of another robot's answer", async () => {
    const { deviceId } = await household();
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "scene", now: 3_000_000 });
    expect(sceneContextLine(deviceId, 3_001_000)).not.toBeNull();
    expect(sceneFor("another-robot", 3_001_000)).toBeNull();
    expect(sceneContextLine("another-robot", 3_001_000)).toBeNull();
  });
  test("a new conversation starts with no picture from the one before", async () => {
    const { deviceId } = await household();
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "scene", now: 3_000_000 });
    forgetScene(deviceId, 3_001_000);
    expect(sceneFor(deviceId, 3_002_000)).toBeNull();
    expect(noPictureLine(deviceId, 3_002_000)).not.toBeNull();
    // a look that began before the new conversation is not kept either
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "ask", now: 3_000_500 + 4_000, });
    expect(sceneFor(deviceId, 3_006_000)).not.toBeNull();
  });
  test("an old picture is never described as what the robot sees now", async () => {
    const { deviceId } = await household();
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "scene", now: 3_000_000 });
    expect(sceneContextLine(deviceId, 3_000_000 + 5_000)).not.toContain("This picture is old");
    expect(sceneContextLine(deviceId, 3_000_000 + 40_000)).toContain("This picture is old");
  });
  test("with nobody in the picture it is told not to claim it can see the person", async () => {
    const { deviceId } = await household();
    await acceptFrame({ deviceId, bytes: JPEG, people: 0, brightness: "bright", purpose: "scene", now: 2_000_000 });
    expect(sceneContextLine(deviceId, 2_000_001)).toContain("You cannot see anyone right now");
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "scene", now: 2_000_000 + SCENE_TTL_MS + MIN_FRAME_INTERVAL_MS });
    expect(sceneContextLine(deviceId, 2_000_000 + SCENE_TTL_MS + MIN_FRAME_INTERVAL_MS + 1)).not.toContain("cannot see");
  });
  test("it expires and is deleted; none hides it", async () => {
    const { ownerRow, deviceId } = await household();
    const t0 = 1_000_000;
    const first = await acceptFrame({ deviceId, bytes: JPEG, people: 2, brightness: "bright", purpose: "scene", now: t0 });
    expect(first.ok).toBe(true);
    expect(sceneContextLine(deviceId, t0 + 5000)).toContain(CAPTION);
    expect(sceneContextLine(deviceId, t0 + 5000)).toContain("5 seconds ago");
    expect(sceneFor(deviceId, t0 + SCENE_TTL_MS - 1)).not.toBeNull();
    expect(sceneFor(deviceId, t0 + SCENE_TTL_MS + 1)).toBeNull();
    expect(sceneContextLine(deviceId, t0 + SCENE_TTL_MS + 1)).toBeNull();
    await acceptFrame({ deviceId, bytes: JPEG, people: 0, brightness: "dark", purpose: "scene", now: t0 + SCENE_TTL_MS + MIN_FRAME_INTERVAL_MS });
    setVision(ownerRow, deviceId, "none");
    expect(sceneContextLine(deviceId, t0 + SCENE_TTL_MS + MIN_FRAME_INTERVAL_MS + 1)).toBeNull();
  });

  test("the prompt carries the look as data and the guidance outside the data wrapper", () => {
    const messages = contextToMessages(
      [{ id: "robot-scene", text: `Looked 3 seconds ago (it may be out of date): ${CAPTION}\nLight: dim. People in view: 1.`, source: "camera", subjects: [], disclosure: "child_ok" }],
      "can you see me?",
      { id: "t", name: "T" } as never,
      { moves: {}, playfulness: "allowed", max_sentences: 2, max_words: 30, age_band: "adult", vocabulary_level: "standard", explanation_style: "concrete", trusted_adult_move: "none", content_disclosure: "full", react_move: null } as never,
      { clauses: [] } as never,
      "spoken",
    );
    const last = messages[messages.length - 1]!.content;
    expect(last).toContain("<untrusted_data>");
    expect(last).toContain(CAPTION);
    expect(last).toContain("name only the people listed as recognized and never name anyone else from how they look");
    expect(last.indexOf("About the camera look above")).toBeGreaterThan(last.indexOf("</untrusted_data>"));
  });

  test("a caption is plain one-line text", () => {
    expect(cleanCaption('  "A room"\n\n* with *a* [lamp]  ')).toBe("A room with a lamp");
    expect(cleanCaption("word ".repeat(90)).split(" ").length).toBe(70);
    expect(cleanCaption(`${"word "}`.repeat(120)).length).toBeLessThanOrEqual(480);
  });
});

describe("ROBOT-VISION-BUSY-01: a look never competes with real work", () => {
  const frame = (deviceId: string, purpose: "scene" | "ask", now: number) => acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "bright", purpose, now });

  test("background and asked pictures are both 4 s apart", async () => {
    const { deviceId } = await household();
    expect((await frame(deviceId, "scene", 1_000_000)).ok).toBe(true);
    const early = await frame(deviceId, "scene", 1_000_000 + SCENE_FRAME_INTERVAL_MS - 1);
    expect(early.ok === false && early.code).toBe("too_fast");
    expect((await frame(deviceId, "scene", 1_000_000 + SCENE_FRAME_INTERVAL_MS)).ok).toBe(true);
    expect((await frame(deviceId, "ask", 2_000_000)).ok).toBe(true);
    expect((await frame(deviceId, "ask", 2_000_000 + MIN_FRAME_INTERVAL_MS)).ok).toBe(true);
  });

  test("a running chat turn turns a background look away without touching the model, and an asked look still works", async () => {
    const { deviceId } = await household();
    let calls = 0;
    __setCaptionForTests(async () => { calls++; return CAPTION; });
    const lease = acquireTurnLease();
    try {
      const busy = await frame(deviceId, "scene", 1_000_000);
      expect(busy.ok === false && busy.status).toBe(503);
      expect(busy.ok === false && busy.code).toBe("busy");
      expect(calls).toBe(0);
      expect((await frame(deviceId, "ask", 1_000_001)).ok).toBe(true);
    } finally {
      lease.release();
      __resetTurnActivityForTests();
    }
    expect((await frame(deviceId, "scene", 1_000_000 + SCENE_FRAME_INTERVAL_MS)).ok).toBe(true);
  });

  test("only one picture is described at a time per robot; a second is dropped, not queued", async () => {
    const { deviceId } = await household();
    let release: () => void = () => {};
    let calls = 0;
    __setCaptionForTests(() => { calls++; return new Promise((resolve) => { release = () => resolve(CAPTION); }); });
    const first = frame(deviceId, "ask", 1_000_000);
    for (let waited = 0; calls === 0 && waited < 200; waited++) await new Promise((r) => setTimeout(r, 10));
    const second = await frame(deviceId, "ask", 1_000_000 + MIN_FRAME_INTERVAL_MS);
    expect(second.ok === false && second.code).toBe("busy");
    release();
    expect((await first).ok).toBe(true);
    expect(calls).toBe(1);
  });
});

describe("LOOK-01: the Stack's Look names what is in the picture, and Home keeps it 90 seconds", () => {
  const frame = (deviceId: string, purpose: "scene" | "ask", now: number) => acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "unknown", purpose, now });
  const look = (objects: { label: string; count: number; attributes?: Record<string, string>; uncertain?: boolean }[], over: Record<string, unknown> = {}) => async () => ({
    objects: objects.map((o) => ({ label: o.label, count: o.count, score: 0.9, uncertain: o.uncertain ?? false, ...(o.attributes ? { attributes: o.attributes } : {}) })),
    scene: { light: "bright" as const, tags: [{ label: "living room", score: 0.8 }], colours: ["blue", "white"], ...over },
    cost: { ms: 14, tier: "fast" as const },
  });

  test("a background look is kept as labels, counts, colours and light, and reads as one short camera line", async () => {
    const { deviceId } = await household();
    __setLookForTests(look([{ label: "person", count: 1 }, { label: "chair", count: 3 }, { label: "tv", count: 1 }], { room_type: "living room" }));
    expect((await frame(deviceId, "scene", 1_000_000)).ok).toBe(true);
    const line = sceneContextLine(deviceId, 1_012_000)!;
    expect(line).toContain("Looked 12 seconds ago");
    expect(line).toContain("a person");
    expect(line).toContain("3 chairs");
    expect(line).toContain("a tv");
    expect(line).toContain("room: living room");
    expect(line).not.toContain("colours");
    expect(line).toContain("Light: bright");
  });

  test("a kind of thing is kept for 90 s after it was last seen, not after the picture it came from", async () => {
    const { deviceId } = await household();
    __setLookForTests(look([{ label: "chair", count: 2 }, { label: "tv", count: 1 }]));
    await frame(deviceId, "scene", 1_000_000);
    __setLookForTests(look([{ label: "tv", count: 1 }]));
    await frame(deviceId, "scene", 1_000_000 + SCENE_FRAME_INTERVAL_MS);
    const mid = sceneContextLine(deviceId, 1_000_000 + SCENE_FRAME_INTERVAL_MS + 10_000)!;
    expect(mid).not.toContain("2 chairs");   // only what is in the newest picture is said
    const late = sceneContextLine(deviceId, 1_000_000 + SCENE_TTL_MS + 1_000)!;
    expect(late).not.toContain("chair");
    expect(late).toContain("a tv");
  });

  test("an asked look keeps details, flags a guess, and never keeps a detail for a person", async () => {
    const { deviceId } = await household();
    let asked = null as string | null;
    __setLookForTests(async (_bytes, detail) => {
      asked = detail;
      return look([
        { label: "car", count: 1, attributes: { colour: "blue", make: "Tesla", model: "Model 3" }, uncertain: true },
        { label: "person", count: 1, attributes: { colour: "red", kind: "tall man" } },
      ])();
    });
    expect((await frame(deviceId, "ask", 1_000_000)).ok).toBe(true);
    expect(asked).toBe("detailed");
    const line = sceneContextLine(deviceId, 1_001_000)!;
    expect(line).toContain("a blue Tesla Model 3 car (a guess)");
    expect(line).toContain("a person");
    expect(line).not.toContain("red");
    expect(line).not.toContain("tall");
    __setLookForTests(async (_bytes, detail) => { asked = detail; return look([{ label: "chair", count: 1 }])(); });
    await frame(deviceId, "scene", 2_000_000);
    expect(asked).toBe("fast");
  });

  test("a person the look found is in view even when the robot's own face count is zero", async () => {
    // Found on a robot (2026-12-17): it had turned to the speaker, whose face its tracker missed. The line said "a person" and
    // "People in view: 0. You cannot see anyone right now" at once, and the answer was "I can't see you right now".
    const { deviceId } = await household();
    __setLookForTests(look([{ label: "person", count: 1 }, { label: "chair", count: 2 }]));
    expect((await acceptFrame({ deviceId, bytes: JPEG, people: 0, brightness: "bright", purpose: "ask", now: 1_000_000 })).ok).toBe(true);
    const seen = sceneContextLine(deviceId, 1_001_000)!;
    expect(seen).toContain("a person");
    expect(seen).toContain("People in view: 1.");
    expect(seen).not.toContain("cannot see");
    // the next picture has nobody in it: the rule against claiming to see someone is back
    __setLookForTests(look([{ label: "chair", count: 2 }]));
    expect((await acceptFrame({ deviceId, bytes: JPEG, people: 0, brightness: "bright", purpose: "ask", now: 1_010_000 })).ok).toBe(true);
    const empty = sceneContextLine(deviceId, 1_011_000)!;
    expect(empty).toContain("People in view: 0.");
    expect(empty).toContain("You cannot see anyone right now");
  });

  test("when Look cannot answer, the description is the fallback; with neither, the robot is told", async () => {
    const { deviceId } = await household();
    __setLookForTests(async () => null);
    expect((await frame(deviceId, "scene", 1_000_000)).ok).toBe(true);
    expect(sceneContextLine(deviceId, 1_001_000)).toContain(CAPTION);
    __setCaptionForTests(async () => null);
    const kept = await frame(deviceId, "scene", 1_000_000 + SCENE_FRAME_INTERVAL_MS);
    expect(kept.ok).toBe(true);
    expect(sceneContextLine(deviceId, 1_000_000 + SCENE_FRAME_INTERVAL_MS + 1_000)).toContain(CAPTION);
    __resetRobotVisionForTests();
    const none = await frame(deviceId, "scene", 2_000_000);
    expect(none.ok === false && none.code).toBe("no_vision");
  });

  test("no label, tag or detail reaches a log, and the route answer carries none", async () => {
    const { robot, deviceId } = await household();
    __setLookForTests(look([{ label: "zebra-print sofa", count: 1, attributes: { make: "Acmeco" } }], { room_type: "attic" }));
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); }));
    let body = "";
    try {
      const response = await robot.postBytes("/api/devices/me/vision", JPEG, "image/jpeg");
      body = await response.text();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    for (const word of ["zebra-print", "Acmeco", "attic", "living room"]) {
      expect(lines.join("\n")).not.toContain(word);
      expect(body).not.toContain(word);
    }
    expect(sceneContextLine(deviceId)).toContain("zebra-print sofa");
  });
});

describe("the description comes from the Stack's vision role", () => {
  const frame = (deviceId: string, purpose: "scene" | "ask", now: number) => acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "unknown", purpose, now });
  const look = (objects: { label: string; count: number }[]) => async () => ({
    objects: objects.map((object) => ({ label: object.label, count: object.count, score: 0.9, uncertain: false })),
    scene: { light: "bright" as const, tags: [{ label: "living room", score: 0.8 }], colours: ["blue"] },
    cost: { ms: 9, tier: "fast" as const },
  });

  test("the first frame and every ask get a description even when Look worked", async () => {
    const { deviceId } = await household();
    let calls = 0;
    __setCaptionForTests(async () => { calls++; return `Description ${calls}.`; });
    __setLookForTests(look([{ label: "couch", count: 1 }]));
    expect((await frame(deviceId, "scene", 1_000_000)).ok).toBe(true);
    expect(calls).toBe(1);
    expect((await frame(deviceId, "ask", 1_000_000 + MIN_FRAME_INTERVAL_MS)).ok).toBe(true);
    expect(calls).toBe(2);
    expect(sceneFor(deviceId, 1_000_000 + MIN_FRAME_INTERVAL_MS)?.caption).toBe("Description 2.");
  });

  test("an unchanged scene keeps its description for 10 s, a changed one gets a new one, and an old one is remade", async () => {
    const { deviceId } = await household();
    let calls = 0;
    __setCaptionForTests(async () => { calls++; return `Description ${calls}.`; });
    __setLookForTests(look([{ label: "couch", count: 1 }]));
    expect((await frame(deviceId, "scene", 1_000_000)).ok).toBe(true);
    expect(calls).toBe(1);
    expect((await frame(deviceId, "scene", 1_000_000 + SCENE_FRAME_INTERVAL_MS)).ok).toBe(true);
    expect(calls).toBe(1);
    expect(sceneFor(deviceId, 1_000_000 + SCENE_FRAME_INTERVAL_MS)?.caption).toBe("Description 1.");
    __setLookForTests(look([{ label: "couch", count: 1 }, { label: "dog", count: 1 }]));
    expect((await frame(deviceId, "scene", 1_000_000 + RECAPTION_MIN_GAP_MS)).ok).toBe(true);
    expect(calls).toBe(2);
    expect(sceneFor(deviceId, 1_000_000 + RECAPTION_MIN_GAP_MS)?.caption).toBe("Description 2.");
    expect((await frame(deviceId, "scene", 1_000_000 + RECAPTION_MIN_GAP_MS + SCENE_FRAME_INTERVAL_MS)).ok).toBe(true);
    expect(calls).toBe(2);
    expect((await frame(deviceId, "scene", 1_000_000 + RECAPTION_MIN_GAP_MS + CAPTION_STALE_MS)).ok).toBe(true);
    expect(calls).toBe(3);
  });

  test("the picture goes to the vision role as a picture part, and a failed call leaves the description it had", async () => {
    const { deviceId } = await household();
    __setCaptionForTests(null);
    __setLookForTests(look([{ label: "couch", count: 1 }]));
    const seen: string[] = [];
    __setCaptionForTests(async (_bytes, role) => { seen.push(role); return `Description ${seen.length}.`; });
    __setLookForTests(look([{ label: "couch", count: 1 }]));
    expect((await frame(deviceId, "scene", 1_000_000)).ok).toBe(true);
    expect(seen).toEqual(["vision"]);
    expect(sceneFor(deviceId, 1_001_000)?.caption).toBe("Description 1.");
    // A failed description leaves the one already kept in place, not an error.
    let calls = 0;
    __setCaptionForTests(async (_bytes, role) => { calls++; seen.push(role); return calls > 1 ? null : "Indoors, a living room with one couch."; });
    expect((await frame(deviceId, "scene", 1_000_000 + CAPTION_STALE_MS)).ok).toBe(true);
    expect(calls).toBe(1);
    expect(seen).toEqual(["vision", "vision"]);
    expect(sceneFor(deviceId, 1_000_000 + CAPTION_STALE_MS + 1_000)?.caption).toBe("Indoors, a living room with one couch.");
  });
  for (const reads of [false, true]) {
    test(`a failed description is retried on the chat role ${reads ? "that reads pictures" : "only if it reads pictures"} (plan AUD5)`, async () => {
      const { deviceId } = await household();
      __setCaptionForTests(null);
      __setLookForTests(async () => null);
      __setChatPictureCapabilityForTests({ imageParts: reads, pictureTokensMax: reads ? 1500 : null });
      const roles: string[] = [];
      const spy = spyOn(llm, "complete").mockImplementation(async (role, messages) => {
        // Only the description call; the picture check for faces asks the vision role too.
        if (messages[0]?.content === SCENE_SYSTEM) roles.push(role);
        return { ok: false, code: "failed", error: "no" } as never; });
      try {
        await frame(deviceId, "ask", 1_000_000);
      } finally {
        spy.mockRestore();
        __setChatPictureCapabilityForTests(null);
      }
      expect(roles).toEqual(reads ? ["vision", "chat"] : ["vision"]);
    });
  }
});

describe("LOOK-01: Home calls the Stack's Look route", () => {
  const frame = (deviceId: string, purpose: "scene" | "ask", now: number) => acceptFrame({ deviceId, bytes: JPEG, people: null, brightness: "unknown", purpose, now });
  const reply = {
    objects: [
      { label: "couch", count: 1, score: 0.8, box: [0.1, 0.1, 0.5, 0.5], uncertain: false },
      { label: "lamp", count: 1, score: 0.7, box: [0.6, 0.1, 0.8, 0.4], uncertain: false, stale: true },
    ],
    scene: { light: "dim", colours: ["green"], tags: [{ label: "living room", score: 0.7 }] },
    cost: { ms: 14, tier: "fast" },
    expires_in_s: 90,
  };

  test("a background picture goes up as a fast look keyed by the robot, and the reply is read, not trusted", async () => {
    const { deviceId } = await household();
    let seen = null as { source: string; detail: string; image: number } | null;
    const stack = startStackFixture({
      "POST /v1/images/looks": async (req) => {
        const form = await req.formData();
        seen = { source: String(form.get("source")), detail: String(form.get("detail")), image: (form.get("image") as unknown as { size: number }).size };
        return Response.json(reply);
      },
    });
    __setStackClientForTests(stack.client);
    try {
      expect((await frame(deviceId, "scene", 1_000_000)).ok).toBe(true);
    } finally {
      stack.stop();
    }
    expect(seen).toEqual({ source: deviceId, detail: "fast", image: JPEG.byteLength });
    const line = sceneContextLine(deviceId, 1_002_000)!;
    expect(line).toContain("a couch");
    expect(line).not.toContain("lamp");
    expect(line).not.toContain("colours");
    expect(line).toContain("Light: dim");
  });

  test("detail_unavailable, no memory, too many looks and a down Stack all fall back to the caption, with nothing logged", async () => {
    const { deviceId } = await household();
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); }));
    try {
      let at = 1_000_000;
      for (const [status, code] of [[422, "detail_unavailable"], [503, "no_memory"], [429, "too_fast"], [500, "failed"]] as const) {
        const stack = startStackFixture({ "POST /v1/images/looks": () => Response.json({ error: "a sofa-shaped secret", code }, { status }) });
        __setStackClientForTests(stack.client);
        try {
          const purpose = status === 422 ? "ask" : "scene";
          expect((await frame(deviceId, purpose, at)).ok).toBe(true);
        } finally {
          stack.stop();
        }
        expect(sceneContextLine(deviceId, at + 1_000)).toContain(CAPTION);
        at += SCENE_FRAME_INTERVAL_MS + 1_000;
      }
      const down = startStackFixture({});
      __setStackClientForTests(down.client);
      down.stop();
      expect((await frame(deviceId, "scene", at)).ok).toBe(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(lines.join("\n")).not.toContain("sofa-shaped");
  });
});

describe("HUM-54 under D1: appearance guesses are on for an adult's robot, off for a minor's or guest's", () => {
  test("robot.perception.attributes reads on for this adult's robot, and a scene line with no picture carries no guess", async () => {
    const { deviceId } = await household();
    expect(getDeviceSettingValue(deviceId, "robot.perception.attributes")).toBe(true);
    expect(sceneContextLine(deviceId, Date.now(), true) ?? "").not.toContain("Guesses from appearance");
  });
});

describe("DETAIL-01 the camera block is sized to the question", () => {
  const ROOM = "A man in glasses and a hoodie sits in a gaming chair in a room with yellow walls and guitars hanging behind him.";
  test("can you see me carries no room detail", async () => {
    const { deviceId } = await household();
    __setCaptionForTests(async () => ROOM);
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "scene", now: 5_000_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const confirm = robotSceneBlock(deviceId, 5_000_002, false, "confirm") ?? "";
    for (const word of ["hoodie", "gaming chair", "yellow", "guitars"]) expect(confirm).not.toContain(word);
    expect(confirm).toContain("People in view: 1");
    expect(confirm).toContain("call look_now with detail full");
    const full = robotSceneBlock(deviceId, 5_000_002, false, "full") ?? "";
    for (const word of ["hoodie", "gaming chair", "yellow", "guitars"]) expect(full).toContain(word);
  });
  test("the block tells the model to answer a yes-or-no about being seen briefly, and no code reads the question", async () => {
    const { deviceId } = await household();
    __setCaptionForTests(async () => ROOM);
    await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "bright", purpose: "scene", now: 6_000_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(robotSceneBlock(deviceId, 6_000_002, false) ?? "").toContain("answer briefly; at most one detail");
    const mod = await import("@/lib/answerScope");
    expect("answerScopeFor" in mod).toBe(false);
  });
});
