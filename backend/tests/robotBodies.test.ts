import { describe, expect, test } from "bun:test";
import { matchRobotRoute, robotSessionMayReach as specRule, ROBOT_BODIES } from "@maipai/spec/records/robot.js";
import { robotSessionMayReach } from "@/middleware/auth";
import { discoverRobots, type AdvertisedService, type RobotBrowserHost } from "@/lib/robotDiscovery";
import { parseRobotCommand } from "@/lib/robotCommands";

const service = (type: string, name: string): AdvertisedService => ({
  fqdn: `${name}._${type}._tcp.local`,
  name,
  host: `${type}.local`,
  port: 8000,
  txt: { robot_name: name },
});

/** Each service type answers with its own robot, as two kinds of body on one network would. */
const host: RobotBrowserHost = {
  find({ type }) {
    return {
      on(_event, handler) {
        handler(service(type, type === "reachy-mini" ? "reachy_mini" : "Chan"));
        return this;
      },
      stop() {},
    };
  },
  destroy() {},
};

describe("a second kind of body", () => {
  test("(plan C5) is discovered beside the first and keeps its own name", async () => {
    const found = await discoverRobots(1, { createHost: () => host, bodies: [...ROBOT_BODIES, { discovery: "other-body" }] });
    expect(found.map((robot) => robot.name).sort()).toEqual(["Chan", "reachy_mini"]);
    expect(parseRobotCommand("Chan, be quiet", ["Chan"])?.id).toBe("be_quiet");
    expect(parseRobotCommand("Reachy, be quiet", ["Chan"])).toBeNull();
    expect(parseRobotCommand("Reachy, be quiet")).toBeNull();
  });
});

describe("one rule for a robot session", () => {
  test("(plan C6) Home and spec give the same answer for every route, urgent ones included", () => {
    expect(robotSessionMayReach).toBe(specRule);
    expect(robotSessionMayReach("POST", "/api/urgent/cues")).toBe(true);
    expect(matchRobotRoute("POST", "/api/auth/devices/redeem")).toBeDefined();
    expect(robotSessionMayReach("POST", "/api/auth/devices/redeem", ["mic", "speaker", "camera", "screen"])).toBe(false);
  });
});
