// HL-LIVE: what each kind of person is offered, proved the way the live hub applies it (same gate functions, linked services faked).
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { houseAccess } from "@/lib/house/access";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { resolveTurnBudget, withTurnToolGates } from "@/lib/turnMachine/budget";
import { resetDb } from "../../../tests/reset-db";
import { HOUSEHOLD_TOOLS, allowedHouseholdIds } from "./index";

const PEOPLE = [["owner", "proof-owner", "owner", "adult"], ["adult", "proof-adult", "adult", "adult"], ["teen", "proof-teen", "teen", "teen"], ["child", "proof-child", "child", "child"]] as const;
const offered = (id: string, role: string, band: string) => allowedHouseholdIds({ actor: { id, role } as never, band, surfaceClass: "written", spoken: false, bare: false });
const noGates = [false, false, false, false, false, false, false, false, null, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false] as const;

beforeEach(() => {
  resetDb();
  const now = "2026-12-07T00:00:00.000Z";
  for (const [, id, role] of PEOPLE) db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:proof" }).onConflictDoNothing().run();
});
function linkEverything(): void {
  for (const [key, value] of Object.entries({ "household.immich.url": "http://192.168.1.20:2283", "household.plex.url": "http://192.168.1.21:32400", "household.overseerr.url": "http://192.168.1.22:5055", "household.frigate.url": "http://192.168.1.23:5000", "household.family_files.url": "http://192.168.1.24:5005", "household.paddy.url": "http://192.168.1.25:8080", "household.places.enabled": true })) expect(setHouseholdSettingValue(key, value).ok).toBe(true);
  for (const [, id] of PEOPLE) for (const [key, value] of Object.entries({ "person.immich.api_key": "k", "person.plex.token": "k", "person.overseerr.api_key": "k", "person.family_files.login": "u:p", "person.family_files.folder": "/h/x", "person.paddy.token": "k" })) expect(setValue({ id, role: "owner" } as never, `person:${id}`, key, value).ok).toBe(true);
}

describe("offered on a written turn", () => {
  test("with no service linked, no household tool is offered to anyone", () => {
    for (const [, id, role, band] of PEOPLE) expect(offered(id, role, band)).toEqual([]);
  });
  test("with every service linked: adults get all six, a teen loses camera events, a child also loses places", () => {
    linkEverything();
    const all = ["photos", "media", "camera_events", "family_files", "places", "printer"];
    expect(offered("proof-owner", "owner", "adult")).toEqual(all);
    expect(offered("proof-adult", "adult", "adult")).toEqual(all);
    expect(offered("proof-teen", "teen", "teen")).toEqual(all.filter((id) => id !== "camera_events"));
    expect(offered("proof-child", "child", "child")).toEqual(all.filter((id) => id !== "camera_events" && id !== "places"));
    expect(HOUSEHOLD_TOOLS.map((tool) => tool.id)).toEqual([...all, "storage", "money"]); // storage needs a storage instance; money is off until the household turns it on
  });
  test("a guest and a spoken turn get none, even with everything linked", () => {
    linkEverything();
    expect(offered("proof-adult", "guest", "adult")).toEqual([]);
    expect(allowedHouseholdIds({ actor: { id: "proof-adult", role: "adult" } as never, band: "adult", surfaceClass: "written", spoken: true, bare: false })).toEqual([]);
  });
  test("the base tools are unchanged by the household tools; they only add", () => {
    linkEverything();
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    const plain = withTurnToolGates(base, ...noGates, []).tools_offered;
    const withAll = withTurnToolGates(base, ...noGates, offered("proof-adult", "adult", "adult")).tools_offered;
    expect(plain.every((id) => withAll.includes(id))).toBe(true);
    expect(withAll.filter((id) => !plain.includes(id)).sort()).toEqual(["camera_events", "family_files", "media", "photos", "places", "printer"]);
    expect(withAll.length).toBeLessThanOrEqual(16);
  });
});

describe("smart home sensitive devices", () => {
  const entity = (kind: string, sensitive: string) => ({ id: `${kind}.x`, name: "x", kind, area: "a", state: "off", sensitive, deviceClass: null, rgb: null, brightness: null, sceneMembers: null }) as never;
  const roomGrant = [{ action: "house.control:default/area:a", effect: "allow" }, { action: "house.see:default/area:a", effect: "allow" }] as never;
  test("a room grant never reaches a lock, garage, alarm or camera for a teen or a child; adults need to confirm", () => {
    for (const [kind, sensitive] of [["lock", "lock"], ["cover", "garage"], ["alarm", "alarm"], ["camera", "camera"]] as const) {
      for (const [, id, role, band] of PEOPLE) {
        const result = houseAccess({ actor: { id, role, band } as never, permissions: roomGrant, entity: entity(kind, sensitive), level: "control" });
        expect([role, result.allowed, result.confirm]).toEqual(band === "adult" ? [role, true, true] : [role, false, false]);
      }
    }
  });
  test("a child is never allowed one, even with a grant on the item itself", () => {
    const itemGrant = (kind: string) => [{ action: `house.control:default/entity:${kind}.x`, effect: "allow" }] as never;
    for (const [kind, sensitive] of [["lock", "lock"], ["cover", "garage"], ["alarm", "alarm"], ["camera", "camera"]] as const) {
      expect(houseAccess({ actor: { id: "proof-child", role: "child", band: "child" } as never, permissions: itemGrant(kind), entity: entity(kind, sensitive), level: "control" }).allowed).toBe(false);
    }
  });
});

describe("module loading", () => {
  test("loading lib/household before anything else does not trip over the offer registry", () => {
    const result = Bun.spawnSync(["bun", "-e", 'await import("@/lib/household"); await import("@/lib/projects/tool"); console.log("ok")'], { cwd: `${import.meta.dir}/../../..`, env: { ...process.env, MAIPAI_DATA_DIR: process.env.MAIPAI_DATA_DIR ?? "" } });
    expect(result.stderr.toString()).not.toContain("before initialization");
    expect(result.stdout.toString()).toContain("ok");
  });
});
