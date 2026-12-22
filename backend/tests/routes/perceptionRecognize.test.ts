import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { createApiKey } from "@/lib/apiKeys";
import { __setPerceptionDepsForTests } from "@/routes/perception";
import { robotSource } from "@/lib/perception/intake";
import { app } from "@/app";
import { setHouseholdSettingValue } from "@/lib/settings";
import { storeRobotCredential } from "@/lib/robotCredentials";

export const LAN = { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } };
import type { RecognitionRequest } from "@maipai/spec/gen/ts/recognition-request.js";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
const RESULT = { source_id: "source-x", at: new Date().toISOString(), narration: "A person is at the door.", confidence: 0.9, tiers: [], withheld: [] };
let seen: { request: RecognitionRequest; opts: unknown }[] = [];
beforeEach(() => { resetDb(); seen = []; __setPerceptionDepsForTests({ recognize: (async (request: RecognitionRequest, _b: Uint8Array, opts: unknown) => { seen.push({ request, opts }); return RESULT; }) as never, recent: () => [RESULT, { ...RESULT, narration: "newest" }] as never }); });
afterEach(() => __setPerceptionDepsForTests(null));

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerRow = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  return { owner, ownerRow };
}
async function member(owner: TestClient, name: string, role: "child" | "teen") {
  const { id } = (await (await owner.post("/api/people", { displayName: name, role })).json()) as { id: string };
  const client = new TestClient();
  await client.post("/api/auth/select", { personId: id });
  return client;
}
function form(picture: Uint8Array = JPEG, request: unknown = { source_id: "source-chat-upload", media: { kind: "inline" }, context: { surface: "camera", asker_id: null, learn: true } }) {
  const f = new FormData();
  f.set("request", JSON.stringify(request));
  f.set("picture", new Blob([picture], { type: "image/jpeg" }), "picture.jpg");
  return f;
}
const recognizeAs = (client: TestClient, f = form()) => client.postForm("/api/perception/recognize", f);

describe("POST /api/perception/recognize", () => {
  test("an adult session gets a result; surface chat, asker is the person, learn forced off", async () => {
    const { owner, ownerRow } = await household();
    const res = await recognizeAs(owner);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { narration: string }).narration).toBe("A person is at the door.");
    expect(seen[0]!.request.context).toMatchObject({ surface: "chat", asker_id: ownerRow.id, learn: false });
  });

  test("a child session is refused with a readable reason", async () => {
    const { owner } = await household();
    const child = await member(owner, "Pippa", "child");
    const res = await recognizeAs(child);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain("adults");
    expect(seen.length).toBe(0);
  });

  test("a paired robot gets surface robot and its own source id, whatever it sent", async () => {
    const { ownerRow } = await household();
    setHouseholdSettingValue("home.robots.enabled", true);
    const { token, deviceId } = issueDeviceToken(ownerRow.id, "robot", "StackChan", ["mic", "speaker", "camera"]);
    storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
    const robot = new TestClient();
    expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
    const res = await recognizeAs(robot);
    expect(res.status).toBe(200);
    expect(seen[0]!.request.source_id).toBe(robotSource(deviceId).id);
    expect(seen[0]!.request.context).toMatchObject({ surface: "robot", learn: false });
  });

  test("a perception API key gets surface agent with no asker", async () => {
    const { ownerRow } = await household();
    const { secret } = createApiKey(ownerRow, { name: "Agent", scopes: ["perception"], expires_in_days: 30 });
    const res = await app.request("https://localhost/api/perception/recognize", { method: "POST", headers: { host: "localhost", authorization: `Bearer ${secret}` }, body: form() }, LAN);
    expect(res.status).toBe(200);
    expect(seen.at(-1)!.request.context).toMatchObject({ surface: "agent", asker_id: null, learn: false });
  });

  test("a non-JPEG and a 5 MB picture are refused with what to do", async () => {
    const { owner } = await household();
    const notJpeg = await recognizeAs(owner, form(new TextEncoder().encode("hello")));
    expect(notJpeg.status).toBe(415);
    expect(((await notJpeg.json()) as { error: string }).error).toContain("JPEG");
    const big = new Uint8Array(5 * 1024 * 1024); big.set(JPEG);
    const tooBig = await recognizeAs(owner, form(big));
    expect(tooBig.status).toBe(413);
    expect(seen.length).toBe(0);
  });
});

describe("GET /api/perception/recent", () => {
  test("an adult reads newest first; a teen is refused", async () => {
    const { owner } = await household();
    const res = await owner.get("/api/perception/recent");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { narration: string }[])[0]!.narration).toBe("newest");
    const teen = await member(owner, "Juniper", "teen");
    expect((await teen.get("/api/perception/recent")).status).toBe(403);
  });
});
