// SHB-32: the call the code makes for "turn it off" (one target named "it") must pass the policy node, so the tool node can turn it into
// the devices that were just changed. Driven through the real policy node on a robot turn.
import { beforeEach, expect, test } from "bun:test";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { POINT_BACK_TARGET } from "@/lib/house/tool";
import { setHouseholdSettingValue } from "@/lib/settings";
import type { TurnState } from "@/lib/turnMachine/contract";
import { policyNode } from "@/lib/turnMachine/nodes/policy";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); people = createBenchPeople(); });

test("the policy node lets the code-made \"it\" call through to the tool node", async () => {
  const now = new Date().toISOString();
  db.insert(devices).values({ id: "robot-kitchen", kind: "robot", name: "Rivet", area: "Kitchen", personId: people.owner.id, createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const { __setHouseRegistryCacheDepsForTests, clearHouseRegistry } = await import("@/lib/house/cache");
  setHouseholdSettingValue("home.base_url", "http://192.168.1.20:8123");
  setHouseholdSettingValue("home.access_token", "test-token");
  clearHouseRegistry();
  const rows = [{ id: "light.porch", name: "Porch", state: "on", area: "out", dc: "", rgb: [], bri: 0, ents: [] }];
  __setHouseRegistryCacheDepsForTests({ read: (key) => key === "home.base_url" ? "http://192.168.1.20:8123" : "test-token", fetch: async (_url, init) => new Response(JSON.parse(String(init.body)).template.includes("states") ? JSON.stringify(rows) : JSON.stringify([{ id: "out", name: "Outside" }])) });
  const state = { actor: people.owner, surface: "robot", deviceId: "robot-kitchen", speakerEvidence: { person: people.owner.id, basis: "voice", level: "confirmed" }, context: [{ id: "robot-mood", source: "page", text: "mood", subjects: [] }], crisis: false, temporary: false, utterance: "turn it off", houseAllowed: true, houseContext: { visible: [], areas: [] } } as unknown as TurnState;
  const result = await policyNode(state, { calls: [{ id: "house-point-back", tool: "house", args: { action: "turn_off", targets: [{ name: POINT_BACK_TARGET }] } }] }, new AbortController().signal);
  clearHouseRegistry();
  __setHouseRegistryCacheDepsForTests(undefined);
  const text = JSON.stringify(result);
  expect(text).toContain("\"allow\":true");
  expect(text).not.toContain("\"allow\":false");
});
