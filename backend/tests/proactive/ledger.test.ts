// PROACT-03: the stored ledger. Said once survives a restart (a fresh read of the table), an update reopens an
// acknowledged item, the opener list is the last 8, and rows older than 7 days are deleted.
import { beforeEach, describe, expect, test } from "bun:test";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { addPerson } from "../companionTalkFixture";
import { resetDb } from "./../reset-db";
import { acknowledge, dismissItem, ledgerFor, lastIntent, lastLowTierSaidAt, recentOpeners, recordSaid, toldToday, householdLedgerFor } from "@/lib/proactive/ledger";
import { ledgerAfterAnnounce } from "@/lib/proactive/followups";

const NOW = Date.parse("2026-12-23T15:00:00Z");
let r1 = ""; let r2 = "";
const said = (over: Partial<Parameters<typeof recordSaid>[0]> = {}) => recordSaid({ deviceId: r1, source: "weather.severe", fingerprint: "vtec:A", stateKey: "severe|19", tier: 2, telling: "first", intent: "heads_up", opener: "a flood warning is", label: "Flood warning", heard: true, now: NOW, ...over });

describe("proactive ledger", () => {
  beforeEach(() => { resetDb(); addPerson("adult1", "adult"); r1 = issueDeviceToken("adult1", "robot", "Reachy Mini").deviceId; r2 = issueDeviceToken("adult1", "robot", "Reachy Mini").deviceId; });
  test("2 said once survives a restart: the next read still knows", () => {
    expect(ledgerFor(r1, "vtec:A", NOW)).toBeNull();
    said();
    expect(ledgerFor(r1, "vtec:A", NOW + 1000)).toMatchObject({ saidCount: 1, heard: true, acknowledged: false });
    expect(householdLedgerFor("vtec:A", NOW)?.saidCount).toBe(1);
  });
  test("14 acknowledged, then an update reopens it", () => {
    said(); acknowledge("vtec:A");
    expect(ledgerFor(r1, "vtec:A", NOW)?.acknowledged).toBe(true);
    said({ telling: "update", stateKey: "severe|22", now: NOW + 60_000 });
    expect(ledgerFor(r1, "vtec:A", NOW + 60_000)).toMatchObject({ acknowledged: false, followUps: 0, stateKey: "severe|22", saidCount: 2 });
  });
  test("26 dismissed for the household", () => {
    said(); said({ deviceId: r2 });
    expect(dismissItem("vtec:A")).toBe(2);
    expect(householdLedgerFor("vtec:A", NOW)?.dismissed).toBe(true);
  });
  test("follow-ups count since the last update", () => {
    said({ tier: 1, heard: false }); said({ tier: 1, telling: "follow_up", heard: false, now: NOW + 700_000 });
    expect(ledgerFor(r1, "vtec:A", NOW + 800_000)).toMatchObject({ followUps: 1, heard: false });
  });
  test("27 the last 8 openers, newest first, and the last intent", () => {
    for (let i = 0; i < 10; i++) said({ fingerprint: `f${i}`, opener: `opener ${i}`, intent: i % 2 ? "name" : "heads_up", now: NOW + i * 1000 });
    const list = recentOpeners(r1);
    expect(list).toHaveLength(8); expect(list[0]).toBe("opener 9"); expect(list[7]).toBe("opener 2");
    expect(lastIntent(r1)).toBe("name");
    expect(recentOpeners(r2)).toEqual([]);
  });
  test("tier 3 spacing reads the last low-tier telling only", () => {
    said(); expect(lastLowTierSaidAt(r1)).toBeNull();
    said({ tier: 3, fingerprint: "b", now: NOW + 5000 }); expect(lastLowTierSaidAt(r1)).toBe(NOW + 5000);
  });
  test("rows older than 7 days are deleted on the next write; the page lists 24 hours", () => {
    said({ now: NOW - 8 * 86_400_000 }); said({ fingerprint: "new", now: NOW });
    expect(ledgerFor(r1, "vtec:A", NOW)).toBeNull();
    said({ fingerprint: "old", now: NOW - 30 * 3600_000 });
    expect(toldToday([r1], NOW).map((r) => r.fingerprint)).toEqual(["new"]);
  });
  test("28 a refused announce is not marked said", () => {
    const base = { fingerprint: "vtec:A", stateKey: "s" };
    expect(ledgerAfterAnnounce(null, base, "refused:asleep", true, NOW, "first")).toBeNull();
    expect(ledgerAfterAnnounce(null, base, "said", true, NOW, "first")).toMatchObject({ saidCount: 1, heard: true });
  });
});
