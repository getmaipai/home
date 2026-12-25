// COMPANION-PROMPT-01: Home reads the spec's clause table and learns a robot's capabilities from its state frame.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { bodyClauses } from "@maipai/spec/body/ts/clauses.js";
import { CAPABILITIES_REPORTED, createDevice, getDeviceById, mergeReportedCapabilities, reportedCapabilitiesOf } from "@/lib/devices";
import { robotPrefixOptions } from "@/lib/robotBody";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

const client = new TestClient();
let me: PersonRow;
beforeEach(async () => {
  resetDb();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const id = ((await (await client.get("/api/auth/me")).json()) as { id: string }).id;
  me = db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
});

describe("robot body clauses", () => {
  test("a robot that never reported has unknown capabilities and no clauses", () => {
    const robot = createDevice("robot", "Pip", me.id);
    expect(reportedCapabilitiesOf(robot.id)).toBeNull();
    expect(robotPrefixOptions(robot.id)).toEqual({ place: "bot", bodyClauses: [] });
  });
  test("a reported set merges, never removes, and keeps the marker out of the names", () => {
    const robot = createDevice("robot", "Pip", me.id);
    mergeReportedCapabilities(robot.id, ["camera"]);
    mergeReportedCapabilities(robot.id, ["motion"]);
    expect(getDeviceById(robot.id)?.capabilities).toContain(CAPABILITIES_REPORTED);
    expect(reportedCapabilitiesOf(robot.id)?.sort()).toEqual(["camera", "motion"].concat(getDeviceById(robot.id)!.capabilities.filter((c) => !["camera", "motion", CAPABILITIES_REPORTED].includes(c))).sort());
  });
  test("the options carry exactly the spec clauses for the reported names", () => {
    const robot = createDevice("robot", "Pip", me.id);
    mergeReportedCapabilities(robot.id, ["camera", "motion"]);
    expect(robotPrefixOptions(robot.id).bodyClauses).toEqual(bodyClauses(reportedCapabilitiesOf(robot.id)));
  });
  test("no device means no options", () => {
    expect(robotPrefixOptions(undefined)).toEqual({});
  });
});
