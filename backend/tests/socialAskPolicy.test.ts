// SOCIAL-ROBUST-04: the robot turn reaches the limited ask. An unrecognized voice proposing a home change is refused and the owner gets one ask.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import { listApprovals } from "@/lib/approvals";
import type { TurnState } from "@/lib/turnMachine/contract";
import type { PersonRow } from "@/types";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); people = createBenchPeople(); });
const abort = new AbortController().signal;
const robot = (owner: PersonRow, speakerEvidence: unknown) => ({ actor: owner, surface: "robot", deviceId: "robot-kitchen", speakerEvidence, context: [], crisis: false, temporary: false, utterance: "turn on the porch light" }) as unknown as TurnState;

describe("an unrecognized voice and a home change", () => {
  test("five tries make one ask on the owner's screen, and the call is never allowed", async () => {
    const now = new Date().toISOString();
    db.insert(devices).values({ id: "robot-kitchen", kind: "robot", name: "Reachy", area: "Kitchen", personId: people.owner.id, createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
    const { setHouseholdSettingValue } = await import("@/lib/settings");
    const { __setHouseRegistryCacheDepsForTests, clearHouseRegistry } = await import("@/lib/house/cache");
    setHouseholdSettingValue("home.base_url", "http://192.168.1.20:8123");
    setHouseholdSettingValue("home.access_token", "test-token");
    clearHouseRegistry();
    const rows = [{ id: "light.porch", name: "Porch", state: "off", area: "out", dc: "", rgb: [], bri: 0, ents: [] }];
    __setHouseRegistryCacheDepsForTests({ read: (key) => key === "home.base_url" ? "http://192.168.1.20:8123" : "test-token", fetch: async (_url, init) => new Response(JSON.parse(String(init.body)).template.includes("states") ? JSON.stringify(rows) : JSON.stringify([{ id: "out", name: "Outside" }])) });
    for (let i = 0; i < 5; i++) {
      const state = { ...robot(people.owner, { person: null, basis: "unknown", level: "unknown" }), houseAllowed: true, houseContext: { visible: [], areas: [] } } as unknown as TurnState;
      const out = await policyNode(state, { calls: [{ id: "c", tool: "house", args: { action: "turn_on", targets: [{ name: "Porch" }] } }] }, abort);
      expect(out.output.entries[0]?.decision.allow).toBe(false);
    }
    clearHouseRegistry();
    const asks = listApprovals().filter((a) => a.kind === "robot_action");
    expect(asks.length).toBe(1);
    expect(asks[0]!.summary).toBe("Turn on something at home. Asked at the kitchen robot by a voice it did not recognize");
  });
});
