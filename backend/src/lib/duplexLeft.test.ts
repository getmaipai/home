// When the person it is talking to is no longer in the robot's pictures, the reply trails off; it picks up if they come back. The pictures
// go through the real route, the reply through the real two-way session.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { makeRig, RIG_NAME, type Rig } from "@/lib/duplexSpokenRig";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests } from "@/lib/robotVision";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "../../tests/client";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const six = ["First sentence ends here.", "Second sentence ends here.", "Third sentence ends here.", "Fourth sentence ends here.", "Fifth sentence ends here.", "Sixth sentence ends here."];
const long = () => ({ async *[Symbol.asyncIterator]() { yield new Int16Array(32_000); } });
const rigs: Rig[] = [];
afterEach(() => { setSystemTime(); for (const rig of rigs.splice(0)) rig.close(); __resetRobotVisionForTests(); __setLookForTests(null); __setCaptionForTests(null); });

async function talking() {
  setHouseholdSettingValue("home.robots.enabled", true);
  __setCaptionForTests(async () => "A room.");
  __setLookForTests(async () => ({ objects: [], scene: { light: "bright" as const, tags: [], colours: [] }, cost: { ms: 1, tier: "fast" as const } }));
  const rig = makeRig({ reply: six.join(" "), synth: long }); rigs.push(rig);
  const { token } = issueDeviceToken("person-marlow", "robot", RIG_NAME, ["mic", "speaker", "camera"], rig.device);
  storeRobotCredential(rig.device, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  db.update(devices).set({ capabilities: JSON.stringify(["mic", "speaker", "camera"]) }).where(eq(devices.id, rig.device)).run();
  const robot = new TestClient();
  const redeemed = await robot.post("/api/auth/devices/redeem", { token });
  if (redeemed.status !== 200) throw new Error(await redeemed.text());
  let clock = Date.now();
  const see = async (people: number) => { setSystemTime(new Date(clock += 20_000)); const res = await robot.postBytes(`/api/devices/me/vision?purpose=ask&people=${people}`, JPEG, "image/jpeg"); if (res.status !== 200) throw new Error(await res.text()); };
  await see(1);
  await rig.say("Rivet, tell me six things");
  rig.played(1, 3000);
  return { rig, see };
}
const of = (rig: Rig, type: string) => rig.sent.filter((m) => !(m instanceof Uint8Array) && (m as { type?: string }).type === type) as Array<{ generation?: number }>;

describe("stop talking when the listener leaves (plan P40)", () => {
  test("the reply trails off when nobody is in the picture, and picks up when they come back (plan P40)", async () => {
    const { rig, see } = await talking();
    expect(of(rig, "flush")).toHaveLength(0);
    await see(0);
    expect(of(rig, "flush")).toHaveLength(1);
    await see(1);
    expect(of(rig, "audio").map((m) => m.generation)).toEqual([1, 2]);
  });
  test("a person still in the picture changes nothing (plan P40)", async () => {
    const { rig, see } = await talking();
    await see(1);
    expect(of(rig, "flush")).toHaveLength(0);
  });
});
