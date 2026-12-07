// HL-01: the smart_home tool (the `house` tool) gains media players and a cloud label, and keeps Home Assistant LAN-only.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { addressLanFetch } from "@/lib/connectors/instances";
import { houseServiceCall, performHouseAction, supportedActions } from "@/lib/house/act";
import { CLOUD_INTEGRATIONS, classify, fetchHouseRegistry, type HouseEntity, type HouseRegistryLanFetch } from "@/lib/house/registry";
import { runHouseTool } from "@/lib/house/tool";
import type { EffectivePermission } from "@/lib/house/access";
import type { PersonRow } from "@/types";
import { resetDb } from "../../../tests/reset-db";

const ADULT = "person-adulttestuser2";
const player = (extra: Partial<HouseEntity> = {}): HouseEntity => ({ id: "media_player.theater", name: "Theater", kind: "media_player", area: "den", state: "off", sensitive: null, deviceClass: null, rgb: null, brightness: null, sceneMembers: null, ...extra });
const row = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, state: "off", area: "den", dc: "", rgb: [], bri: 0, ents: [], ...extra });
const ok = (value: unknown) => ({ ok: true as const, status: 200, text: JSON.stringify(value), truncated: false });

beforeEach(() => {
  resetDb();
  db.delete(people).run();
  const now = "2026-12-07T00:00:00.000Z";
  db.insert(people).values({ id: ADULT, displayName: "adult", role: "adult", avatarSeed: ADULT, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:testnode" }).run();
});

describe("media players", () => {
  test("a media_player is a controllable kind, not a sensitive one", () => {
    expect(classify("media_player", "")).toEqual({ kind: "media_player", sensitive: null });
    expect(supportedActions(player())).toEqual(["turn_on", "turn_off"]);
    expect(houseServiceCall(player(), { name: "turn_on" })).toEqual({ domain: "media_player", service: "turn_on", data: { entity_id: "media_player.theater" } });
  });
  test("the registry asks Home Assistant for media players and lists them", async () => {
    const templates: string[] = [];
    const lanFetch: HouseRegistryLanFetch = async (_path, init) => {
      const template = JSON.parse(String(init?.body)).template as string;
      templates.push(template);
      return template.includes("area_name") ? ok([{ id: "den", name: "Den" }]) : template.includes("integration_entities") ? ok([]) : ok([row("media_player.theater", "Theater")]);
    };
    const result = await fetchHouseRegistry({ lanFetch, token: "t" });
    expect(result.ok && result.entities.map((entity) => entity.kind)).toEqual(["media_player"]);
    expect(templates.find((template) => template.includes("states |"))).toContain("'media_player'");
  });
  test("turning on a theater that wakes into idle or playing is confirmed; one that stays on standby is not", async () => {
    const seq = (states: string[]) => {
      let reads = 0;
      return async (path: string, init?: { method?: string }) => init?.method === "POST" ? ok({}) : ok({ state: states[Math.min(reads++, states.length - 1)], attributes: {} });
    };
    const woke = await performHouseAction({ lanFetch: seq(["standby", "idle"]) as never, token: "t", entity: player({ state: "standby" }), action: { name: "turn_on" }, sleep: async () => {} });
    expect(woke.ok && woke.undo).toEqual({ name: "turn_off" });
    const stuck = await performHouseAction({ lanFetch: seq(["standby", "standby", "standby", "standby", "standby"]) as never, token: "t", entity: player(), action: { name: "turn_on" }, sleep: async () => {} });
    expect(stuck).toEqual({ ok: false, kind: "not_confirmed" });
    const off = await performHouseAction({ lanFetch: seq(["playing", "off"]) as never, token: "t", entity: player({ state: "playing" }), action: { name: "turn_off" }, sleep: async () => {} });
    expect(off.ok && off.undo).toEqual({ name: "turn_on" });
  });
});

describe("cloud label", () => {
  test("devices of a cloud integration are labeled; others are not; a Home Assistant that cannot answer labels none", async () => {
    const make = (cloud: ReturnType<typeof ok> | { ok: false; kind: "refused" }): HouseRegistryLanFetch => async (_path, init) => {
      const template = JSON.parse(String(init?.body)).template as string;
      return template.includes("area_name") ? ok([{ id: "den", name: "Den" }]) : template.includes("integration_entities") ? cloud : ok([row("cover.garage", "Garage", { dc: "garage" }), row("light.lamp", "Lamp")]);
    };
    const labeled = await fetchHouseRegistry({ lanFetch: make(ok(["cover.garage"])), token: "t" });
    expect(labeled.ok && labeled.entities.map((entity) => [entity.id, entity.cloud])).toEqual([["cover.garage", true], ["light.lamp", false]]);
    const unknown = await fetchHouseRegistry({ lanFetch: make({ ok: false, kind: "refused" }), token: "t" });
    expect(unknown.ok && unknown.entities.every((entity) => entity.cloud === undefined)).toBe(true);
    expect(CLOUD_INTEGRATIONS).toContain("meross_cloud");
  });
  test("a reply about a cloud device says the command left the home network; a local one does not", async () => {
    const grants: EffectivePermission[] = ["see", "control"].map((level) => ({ action: `house.${level}:default/entity:media_player.theater`, effect: "allow" }));
    const run = async (cloud: boolean) => runHouseTool({ actor: { id: ADULT, role: "adult" } as PersonRow, band: "adult", args: { action: "turn_on", targets: [{ name: "Theater" }] }, callId: "c1", deps: {
      loadRegistry: async () => ({ ok: true, areas: [{ id: "den", name: "Den" }], entities: [player({ cloud })] }), permissionsOf: () => grants, brakeMode: () => "do",
      perform: async () => ({ ok: true, before: { state: "off", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "idle", brightness: null, rgb: null, percentage: null, temperature: null }, undo: { name: "turn_off" } }),
      audit: () => {}, undo: () => ({ id: "u1", expiresAt: "2026-12-08T00:00:00.000Z" }),
    } });
    const cloudy = await run(true);
    expect(cloudy.result?.reply?.text).toContain("controlled through its maker's cloud service");
    const local = await run(false);
    expect(local.result?.reply?.text).not.toContain("cloud");
  });
});

describe("Home Assistant stays on the LAN", () => {
  test("a public vanity address or a hostname is refused; only a numeric private address connects", () => {
    for (const url of ["https://ha.example.com", "http://homeassistant.local:8123", "http://203.0.113.4:8123", "http://ha.example.com:8123"]) {
      const result = addressLanFetch("home_assistant", url, { read: () => "tok" });
      expect(result.ok).toBe(false);
      expect(!result.ok && result.reason).toBe("bad_address");
    }
    expect(addressLanFetch("home_assistant", "http://192.168.1.2:8123", { read: () => "tok" }).ok).toBe(true);
  });
});
