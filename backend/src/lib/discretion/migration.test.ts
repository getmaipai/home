import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../../../tests/reset-db";
import { db } from "@/db";
import { discretionLog, discretionTopicEntries, memoryRecords } from "@/db/schema";
import { sql } from "drizzle-orm";

describe("discretion migration", () => {
  beforeEach(() => resetDb());
  test("the label columns and the two tables exist", () => {
    const cols = db.all(sql`PRAGMA table_info(memory_records)`) as { name: string }[];
    for (const c of ["discretion", "discretion_topics", "source_kind", "discretion_owner", "audience", "subjects", "release_at", "fades_at", "label_source", "last_seen_at"]) expect(cols.map((x) => x.name), c).toContain(c);
    expect(Array.isArray(db.select().from(discretionLog).all())).toBe(true);
    expect(Array.isArray(db.select().from(discretionTopicEntries).all())).toBe(true);
    expect(memoryRecords).toBeDefined();
  });
});
