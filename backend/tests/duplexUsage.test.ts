// FIX-01: proof of who still rides the old duplex wire. noteDuplexConnection keeps a last-seen time and a
// rolling 14 day count per device in the device row's own metadata; duplexUsageReport turns those into rows.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { duplexUsageReport, noteDuplexConnection } from "@/lib/duplexUsage";
import { resetDb } from "./reset-db";

const DAY_MS = 24 * 60 * 60_000;
const BASE = Date.parse("2026-11-02T10:00:00.000Z");

beforeEach(() => { resetDb(); });

function person(name: string): string {
  const id = `person-${name.toLowerCase()}`;
  const at = new Date(BASE).toISOString();
  db.insert(people).values({ id, displayName: name, role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  return id;
}

function device(id: string, kind: string, personId: string): void {
  const at = new Date(BASE).toISOString();
  db.insert(devices).values({ id, kind, name: id, personId, capabilities: "[]", watermarks: "{}", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
}

describe("noteDuplexConnection", () => {
  test("two connections from one device give count 2 and the later time", () => {
    const sage = person("Sage");
    device("dev-nova", "robot", sage);
    noteDuplexConnection("dev-nova", BASE);
    noteDuplexConnection("dev-nova", BASE + 2 * DAY_MS);

    const rows = duplexUsageReport(BASE + 3 * DAY_MS);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ deviceId: "dev-nova", kind: "robot", lastSeenAt: new Date(BASE + 2 * DAY_MS).toISOString(), count: 2 });
  });

  test("a device silent for 15 days drops to 0", () => {
    const marlow = person("Marlow");
    device("dev-old", "tv", marlow);
    noteDuplexConnection("dev-old", BASE);
    noteDuplexConnection("dev-old", BASE + DAY_MS);

    const rows = duplexUsageReport(BASE + 15 * DAY_MS);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBe(0);
    expect(rows[0]!.lastSeenAt).toBe(new Date(BASE + DAY_MS).toISOString());
  });

  test("connections older than 14 days fall out of the count while recent ones stay", () => {
    const nova = person("Nova");
    device("dev-mix", "phone", nova);
    noteDuplexConnection("dev-mix", BASE);                                  // 15 days before the report
    noteDuplexConnection("dev-mix", BASE + 3 * DAY_MS);                     // inside the window
    noteDuplexConnection("dev-mix", BASE + 14 * DAY_MS - 60_000);           // just inside the window

    const rows = duplexUsageReport(BASE + 15 * DAY_MS);
    expect(rows[0]!.count).toBe(2);
  });

  test("an unpaired device id is skipped without throwing", () => {
    noteDuplexConnection("dev-ghost", BASE);
    expect(duplexUsageReport(BASE)).toEqual([]);
  });
});

describe("duplexUsageReport", () => {
  test("returns rows of device id, kind, last seen and count across devices", () => {
    const sage = person("Sage");
    device("dev-a", "robot", sage);
    device("dev-b", "browser", sage);
    noteDuplexConnection("dev-a", BASE);
    noteDuplexConnection("dev-b", BASE + DAY_MS);
    noteDuplexConnection("dev-b", BASE + 2 * DAY_MS);

    const rows = duplexUsageReport(BASE + 3 * DAY_MS);
    expect(rows).toHaveLength(2);
    const byId = Object.fromEntries(rows.map((row) => [row.deviceId, row]));
    expect(byId["dev-a"]).toMatchObject({ kind: "robot", lastSeenAt: new Date(BASE).toISOString(), count: 1 });
    expect(byId["dev-b"]).toMatchObject({ kind: "browser", lastSeenAt: new Date(BASE + 2 * DAY_MS).toISOString(), count: 2 });
  });

  test("devices that never spoke the wire are absent", () => {
    const sage = person("Sage");
    device("dev-quiet", "pod", sage);
    device("dev-loud", "desktop", sage);
    noteDuplexConnection("dev-loud", BASE);

    const rows = duplexUsageReport(BASE + DAY_MS);
    expect(rows.map((row) => row.deviceId)).toEqual(["dev-loud"]);
  });
});
