// G05: a real Home event reaches the robot. Sage sets a timer; when it ends Home raises its notice; Sage has turned the robot on as a place to hear
// notices, so the notice goes down the robot's command channel, the whole MaiPai Agent (agent_service.py, as on a robot) wakes a conversation,
// and Home says the notice out loud: the Stack is asked to speak those words and the robot's speaker gets sound. Before Sage chose the robot, the
// same kind of timer is shown in the app and the robot says nothing.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let robot: RobotProcess | undefined;
let ownerId = "";
let deviceToken = "";

beforeAll(async () => {
  stack = new FakeStack();
  home = await HomeProcess.boot({ TZ: "Africa/Abidjan" });     // the hub keeps UTC all year, so "a minute from now" is the same minute here
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string }>)[0]!.id;
  const set = async (key: string, value: unknown) => expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) await set(key, value);
  deviceToken = (await pairRobot(home, owner)).deviceToken;
}, 240_000);

afterAll(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

/** An alarm set for the coming minute (in the hub's own clock, which is this machine's), with a name. Returns the name. */
async function alarmSoon(name: string): Promise<string> {
  const at = new Date(Date.now() + 70_000);      // read in the zone Sage chose (Africa/Abidjan, the same as UTC all year)
  at.setMinutes(at.getMinutes() + at.getTimezoneOffset());
  const clock = `${((at.getHours() + 11) % 12) + 1}:${String(at.getMinutes()).padStart(2, "0")} ${at.getHours() < 12 ? "am" : "pm"}`;
  const ran = await owner.post("/api/plugins/timer/run", { action: "set_alarm", expression: `${clock} called ${name}` });
  expect(ran.status, await ran.clone().text()).toBe(200);
  return name;
}
const rang = async (name: string, ms: number) => {
  const until = Date.now() + ms;
  while (Date.now() < until) { if ((await (await owner.get("/api/notifications")).text()).includes(`Alarm: ${name}`)) return true; await Bun.sleep(1000); }
  return false;
};

test("an alarm that rings is said aloud by the robot to the adult who chose the robot, and not otherwise", async () => {
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, mic: wavWithBursts(60, []), full: true });
  await Bun.sleep(8_000);                                             // the agent is up and the channel is open
  const before = stack.spoken.length;
  await alarmSoon("gym");
  expect(await rang("gym", 150_000), "the first alarm never rang: " + ((await (await owner.get("/api/notifications")).json()) as Array<{ typeId: string; text: string }>).map((n) => n.typeId + ":" + n.text).join(" ; ") + " now=" + new Date().toString() + " HUB: " + home.log.join("").split("\n").filter((l) => /alarm|schedul|notif/i.test(l)).slice(-6).join(" / ")).toBe(true);
  await Bun.sleep(20_000);
  expect(stack.spoken.slice(before).some((s) => /alarm: gym/i.test(s.text)), "the robot said the alarm although Sage never chose the robot").toBe(false);
  expect((await owner.put("/api/settings", { scope: `person:${ownerId}`, key: "notifications.time_sensitive.robot", value: true })).status).toBe(200);
  const mark = stack.spoken.length;
  await alarmSoon("tea");
  expect(await rang("tea", 150_000), "the second alarm never rang").toBe(true);
  const until = Date.now() + 180_000;   // under a loaded machine the robot can take far longer than a minute to say it
  while (!stack.spoken.slice(mark).some((s) => /alarm: tea/i.test(s.text)) && Date.now() < until) await Bun.sleep(500);
  const said = stack.spoken.slice(mark).map((s) => s.text).join(" | ");
  expect(said, "the robot never said the alarm.\nAgent log:\n" + robot.agentLog().split("\n").filter((l) => !/volume set to|link /.test(l)).slice(-14).join("\n")).toMatch(/alarm: tea/i);
  expect(robot.agentLog()).toMatch(/Home notify: waking a conversation/);
  const heardBy = Date.now() + 60_000;  // the hub asks for the speech before the audio reaches the robot, which buffers it before playing
  while (robot.speakerBytes() <= 1000 && Date.now() < heardBy) await Bun.sleep(500);
  expect(robot.speakerBytes(), "the robot's speaker got no sound").toBeGreaterThan(1000);
}, 600_000);
