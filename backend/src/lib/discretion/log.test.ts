// Held-item log for Home discretion (docs/design/companion/discretion-design.md). Companion-owned: nothing here names a bot or a robot.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { discretionLog, memoryRecords } from "@/db/schema";
import { resetDb } from "../../../tests/reset-db";
import { appendLog, countsPerPerson, ownLogHeldItems, readOwnLog, recordHeld } from "./log";

const OWNER = "per-sage-owner";
const OTHER_ADULT = "per-marlow-adult";
const PARENT = "per-nova-parent";

beforeEach(() => {
  // resetDb() clears every table it owns, discretion_log included.
  resetDb();
});

function insertMemory(id: string, text: string, opts?: { discretion?: boolean | null; owner?: string | null; topics?: string[]; sourceKind?: string; fadesAt?: string | null }): void {
  const at = new Date().toISOString();
  db.insert(memoryRecords)
    .values({
      id,
      recordKind: "memory",
      text,
      category: "fact",
      tier: "durable",
      status: "active",
      scope: "person",
      source: "test",
      importance: 0.5,
      createdAt: at,
      lastUsedAt: at,
      hlc: at,
      discretion: opts?.discretion ?? true,
      discretionOwner: opts?.owner ?? OWNER,
      discretionTopics: JSON.stringify(opts?.topics ?? []),
      sourceKind: opts?.sourceKind ?? "overheard",
      fadesAt: opts?.fadesAt ?? null,
    })
    .run();
}

describe("discretion log", () => {
  test("log is signed in and invisible to everyone else", () => {
    // The owner signs in and sees their own entries, newest first.
    insertMemory("mem-one", "Sage keeps a spare key with the neighbor.", { topics: ["home_access"], fadesAt: "2026-12-01T00:00:00.000Z" });
    insertMemory("mem-two", "Sage sees a therapist on Thursdays.", { topics: ["health"] });
    const older = appendLog({ owner: OWNER, kind: "held", memoryId: "mem-one", surface: "voice", listenerClasses: ["household_adult"], reasoning: "Overheard about home access.", fadesAt: "2026-12-01T00:00:00.000Z", now: new Date("2026-11-01T09:00:00.000Z") });
    const newer = appendLog({ owner: OWNER, kind: "withheld", memoryId: "mem-two", surface: "chat", listenerClasses: [], reasoning: "Health detail was not asked for.", now: new Date("2026-11-02T09:00:00.000Z") });
    recordHeld(OWNER, "mem-two", "digest", ["household_adult", "guest"], "Second held pass over the same record.", null);

    const signedInOwner = readOwnLog({ personId: OWNER, signedIn: true }, OWNER);
    // Newest first: the recordHeld() pass just written, then the withheld row, then the older held row.
    expect(signedInOwner.map((row) => [row.id, row.kind])).toEqual([
      [signedInOwner[0]!.id, "held"],
      [newer, "withheld"],
      [older, "held"],
    ]);
    expect(signedInOwner[0]).toEqual({
      id: signedInOwner[0]!.id,
      kind: "held",
      at: signedInOwner[0]!.at,
      memoryId: "mem-two",
      surface: "digest",
      listenerClasses: ["household_adult", "guest"],
      reasoning: "Second held pass over the same record.",
      fadesAt: null,
      alertKind: null,
    });
    expect(signedInOwner[1]).toEqual({
      id: newer,
      kind: "withheld",
      at: "2026-11-02T09:00:00.000Z",
      memoryId: "mem-two",
      surface: "chat",
      listenerClasses: [],
      reasoning: "Health detail was not asked for.",
      fadesAt: null,
      alertKind: null,
    });
    expect(signedInOwner[2]?.listenerClasses).toEqual(["household_adult"]);
    expect(signedInOwner[2]?.fadesAt).toBe("2026-12-01T00:00:00.000Z");

    // The same owner without a signed-in session sees nothing at all.
    expect(readOwnLog({ personId: OWNER, signedIn: false }, OWNER)).toEqual([]);
    expect(ownLogHeldItems({ personId: OWNER, signedIn: false }, OWNER)).toEqual([]);

    // Another adult, an admin and a parent are all signed in elsewhere and see none of it.
    const otherAdult = readOwnLog({ personId: OTHER_ADULT, signedIn: true }, OWNER);
    expect(otherAdult).toEqual([]);
    expect(ownLogHeldItems({ personId: OTHER_ADULT, signedIn: true }, OWNER)).toEqual([]);
    const parent = readOwnLog({ personId: PARENT, signedIn: true }, OWNER);
    expect(parent).toEqual([]);
    expect(ownLogHeldItems({ personId: PARENT, signedIn: true }, OWNER)).toEqual([]);

    // Counts carry no text and no ids, only who holds how much.
    // Two held rows so far: the recordHeld() pass and the older held row. The withheld row is not counted.
    expect(countsPerPerson()).toEqual([{ owner: OWNER, count: 2 }]);
    const json = JSON.stringify(countsPerPerson());
    expect(json).not.toContain("therapist");
    expect(json).not.toContain(newer);

    // The signed-in owner gets the records behind the held rows, with the newest reasoning per record.
    const items = ownLogHeldItems({ personId: OWNER, signedIn: true }, OWNER);
    expect(items.map((item) => item.id)).toEqual(["mem-two", "mem-one"]);
    expect(items[0]).toEqual({
      id: "mem-two",
      text: "Sage sees a therapist on Thursdays.",
      sourceKind: "overheard",
      fadesAt: null,
      discretionTopics: ["health"],
      reasoning: "Second held pass over the same record.",
    });
    expect(items[1]?.discretionTopics).toEqual(["home_access"]);
    expect(items[1]?.reasoning).toBe("Overheard about home access.");

    // An alert_sent row keeps its alert kind and drops any reasoning that came with it.
    const alertId = appendLog({ owner: OWNER, kind: "alert_sent", surface: "notification", listenerClasses: ["household_adult"], reasoning: "Sage said they might hurt themselves tonight.", alertKind: "self_harm", now: new Date("2026-11-03T09:00:00.000Z") });
    const alertRow = readOwnLog({ personId: OWNER, signedIn: true }, OWNER).find((row) => row.id === alertId);
    expect(alertRow?.kind).toBe("alert_sent");
    expect(alertRow?.alertKind).toBe("self_harm");
    expect(alertRow?.reasoning).toBeNull();
    expect(JSON.stringify(db.select().from(discretionLog).all().find((row) => row.id === alertId))).not.toContain("hurt themselves");

    // A record whose discretion is off is not part of the owner's held list.
    insertMemory("mem-three", "Ordinary note about the grocery run.", { discretion: false });
    recordHeld(OWNER, "mem-three", "people_page", ["household_child"], "Not discretionary today.", null);
    const afterPlain = ownLogHeldItems({ personId: OWNER, signedIn: true }, OWNER);
    expect(afterPlain.map((item) => item.id)).toEqual(["mem-two", "mem-one"]);
  });
});