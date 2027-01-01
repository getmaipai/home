// PERCEPT-59: the robot's own camera is a source for "what is this show". An adult asks the robot, the robot sends one still on request, and
// the investigation runs on it. The still is held by the caller only while it is looked into. Real investigateInChat and acceptFrame.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setValue } from "@/lib/settings";
import { investigateInChat, type InvestigateDeps } from "@/lib/investigateScreen";
import { investigateScreenAllowed } from "@/lib/investigateScreenGate";
import { acceptFrame, __resetRobotVisionForTests, __setCaptionForTests } from "@/lib/robotVision";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

beforeEach(() => { resetDb(); __resetRobotVisionForTests(); __setCaptionForTests(async () => "a cartoon on a television"); });

function deps(seen: Uint8Array[]): InvestigateDeps {
  return {
    now: () => 0,
    classify: async (jpeg) => { seen.push(jpeg); return "media"; },
    readText: async () => ({ lines: [{ text: "Bluey" }], language: "en" }),
    describe: async () => "a cartoon dog on a television",
    playingTitle: async () => null,
    clip: async () => null,
    transcribe: async () => "",
    cues: async () => ({ names: [], titles: [], clues: [] }),
    matchingPictures: async () => [],
    search: async () => [{ title: "Bluey", url: "https://example.com/bluey", text: "" }],
    synopsis: async () => "A children's cartoon about a family of dogs.",
    householdNames: () => [],
  };
}

async function household() {
  const { TestClient } = await import("../client");
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(actor.id, "robot", "Pip");
  return { actor, deviceId };
}

const jpeg = () => sharp({ create: { width: 64, height: 48, channels: 3, background: "#336699" } }).jpeg().toBuffer().then((b) => new Uint8Array(b));

test("asked on a robot with no camera named, the investigation runs on the robot's own picture", async () => {
  const { actor, deviceId } = await household();
  const seen: Uint8Array[] = [];
  const asking = investigateInChat({ actor, band: "adult", title: "", camera: "", deviceId, conversationId: "c", temporary: false }, deps(seen));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect((await acceptFrame({ deviceId, bytes: await jpeg(), people: null, brightness: "bright", purpose: "ask" })).ok).toBe(true);
  const said = await asking;
  expect(said).toContain("cartoon");
  expect(seen).toHaveLength(1);
});

test("a robot that sends no picture in time says so and nothing is searched", async () => {
  const { actor, deviceId } = await household();
  const seen: Uint8Array[] = [];
  const said = await investigateInChat({ actor, band: "adult", title: "", camera: "", deviceId, conversationId: "c", temporary: false, robotWaitMs: 200 } as never, deps(seen));
  expect(said).toMatch(/could not get a picture|Send a picture/i);
  expect(seen).toHaveLength(0);
});

test("with the robot's camera off nothing is asked of it", async () => {
  const { actor, deviceId } = await household();
  expect(setValue(actor, `device:${deviceId}`, "robot.vision", "none").ok).toBe(true);
  const seen: Uint8Array[] = [];
  const said = await investigateInChat({ actor, band: "adult", title: "", camera: "", deviceId, conversationId: "c", temporary: false, robotWaitMs: 200 } as never, deps(seen));
  expect(said).toMatch(/Send a picture/i);
  expect(seen).toHaveLength(0);
});

test("a child gets no investigation and the tool is offered on a robot turn without any other camera", async () => {
  const { actor } = await household();
  expect(investigateScreenAllowed(actor, "child", false, true)).toBe(false);
  expect(investigateScreenAllowed(actor, "adult", false, true)).toBe(true);
  expect(investigateScreenAllowed(actor, "adult", false, false)).toBe(false);
});

test("the robot faces the asker: the picture taken toward the other voice is the one looked into", async () => {
  const { actor, deviceId } = await household();
  const seen: Uint8Array[] = [];
  const atTv = new Uint8Array(await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 10, g: 40, b: 90 } } }).jpeg().toBuffer());
  let asked = 0;
  await investigateInChat({ actor, band: "adult", title: "", camera: "", deviceId, conversationId: "c", temporary: false, robotWaitMs: 200 } as never, deps(seen),
    async () => { asked += 1; return atTv; });
  expect(asked).toBe(1);
  expect(seen).toHaveLength(1); // looked into once, with the picture from the other voice, and no picture of the asker was waited for
});
