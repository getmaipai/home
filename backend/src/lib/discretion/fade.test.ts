import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords } from "@/db/schema";
import { resetDb } from "../../../tests/reset-db";
import { markNewHeld, ownerFineToMention, ownerForget, ownerKeep, sweepFaded, touchSeen } from "./fade";

const T0 = new Date("2027-01-01T12:00:00Z");
const day = (n: number) => new Date(T0.getTime() + n * 86_400_000);
const owner = { personId: "person-oliver1", signedIn: true };

function add(id: string, over: Record<string, unknown> = {}) {
  db.insert(memoryRecords).values({
    id, recordKind: "memory", text: "Oliver was watching adult videos", category: "fact", tier: "durable", status: "active", scope: "person",
    source: "test", importance: 0.5, createdAt: T0.toISOString(), lastUsedAt: T0.toISOString(), hlc: "0",
    discretion: true, sourceKind: "overheard", discretionOwner: "person-oliver1", labelSource: "judge", ...over,
  } as never).run();
}
const exists = (id: string) => !!db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();

describe("discretion fade", () => {
  beforeEach(() => resetDb());

  test("fade after 30 days", () => {
    add("mem1-aaaaaa");
    markNewHeld("mem1-aaaaaa", T0);
    sweepFaded(day(29));
    expect(exists("mem1-aaaaaa")).toBe(true);
    expect(sweepFaded(day(31))).toBe(1);
    expect(exists("mem1-aaaaaa")).toBe(false);

    add("mem2-bbbbbb");
    markNewHeld("mem2-bbbbbb", T0);
    touchSeen("mem2-bbbbbb", day(20));
    sweepFaded(day(31));
    expect(exists("mem2-bbbbbb")).toBe(true);
    sweepFaded(day(51));
    expect(exists("mem2-bbbbbb")).toBe(false);

    add("mem3-cccccc");
    markNewHeld("mem3-cccccc", T0);
    expect(ownerKeep(owner, "mem3-cccccc")).toBe(true);
    touchSeen("mem3-cccccc", day(100));
    sweepFaded(day(400));
    expect(exists("mem3-cccccc")).toBe(true);

    add("mem4-dddddd", { sourceKind: "told" });
    markNewHeld("mem4-dddddd", T0);
    sweepFaded(day(400));
    expect(exists("mem4-dddddd")).toBe(true);
  });

  test("owner controls need the owner signed in", () => {
    add("mem5-eeeeee");
    expect(ownerForget({ personId: "person-lucia01", signedIn: true }, "mem5-eeeeee")).toBe(false);
    expect(ownerForget({ personId: "person-oliver1", signedIn: false }, "mem5-eeeeee")).toBe(false);
    expect(exists("mem5-eeeeee")).toBe(true);
    expect(ownerFineToMention(owner, "mem5-eeeeee")).toBe(true);
    add("mem6-ffffff", { labelSource: "list" });
    expect(ownerFineToMention(owner, "mem6-ffffff")).toBe(false);
    expect(ownerForget(owner, "mem6-ffffff")).toBe(true);
    expect(exists("mem6-ffffff")).toBe(false);
  });
});
