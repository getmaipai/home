import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { discretionTopicEntries, memoryRecords } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resetDb } from "../../../tests/reset-db";
import { activeHouseholdTopics, approveTopic, personalTopics, proposeTopic, rejectTopic, removeShippedTopic, topicsFor } from "./topicProposals";

const T0 = new Date("2027-02-01T09:30:00Z");
const sage = { personId: "person-sage", role: "adult" as const, admin: true };
const marlow = { personId: "person-marlow", role: "adult" as const, admin: false };
const novaChild = { personId: "person-nova", role: "child" as const, admin: false };

const eqId = (id: string) => eq(discretionTopicEntries.id, id);

function addMemory(id: string): void {
  db.insert(memoryRecords)
    .values({
      id, recordKind: "memory", text: "Marlow said the refit will cost four thousand", category: "fact", tier: "durable", status: "active",
      scope: "person", source: "test", importance: 0.5, createdAt: T0.toISOString(), lastUsedAt: T0.toISOString(), hlc: "1:0:test",
    })
    .run();
}

describe("discretion topic proposals", () => {
  beforeEach(() => {
    resetDb();
    db.delete(discretionTopicEntries).run();
  });

  test("proposal needs admin approval", () => {
    // A household proposal is pending and absent until an admin approves it.
    const householdId = proposeTopic(marlow, {
      name: "Boat refit budget",
      description: "What the boat refit costs and when.",
      examples: ["Marlow said the refit will cost four thousand"],
      scope: "household",
    });
    expect(householdId.startsWith("dte-")).toBe(true);
    let row = db.select().from(discretionTopicEntries).where(eqId(householdId)).get();
    expect(row?.status).toBe("pending");
    expect(activeHouseholdTopics().some((t) => t.id === "boat-refit-budget")).toBe(false);

    // A non-admin cannot approve.
    expect(approveTopic(marlow, householdId)).toBe(false);
    row = db.select().from(discretionTopicEntries).where(eqId(householdId)).get();
    expect(row?.status).toBe("pending");

    // An admin may approve their own proposal; origin becomes admin.
    expect(approveTopic(sage, householdId)).toBe(true);
    row = db.select().from(discretionTopicEntries).where(eqId(householdId)).get();
    expect(row?.status).toBe("approved");
    expect(row?.decidedBy).toBe("person-sage");
    expect(row?.decidedAt).not.toBeNull();
    const approved = activeHouseholdTopics().find((t) => t.id === "boat-refit-budget");
    expect(approved?.origin).toBe("admin");
    expect(approved?.default).toBe("discretion");
    expect(approved?.applies_to).toEqual(["subject"]);
    expect(approved?.sources).toEqual(["told", "witnessed", "inferred", "screen", "overheard"]);
    expect(approved?.near_misses).toEqual([]);

    // A personal proposal is active at once, for that person only.
    const personalId = proposeTopic(novaChild, {
      name: "Nova's tree house",
      description: "Where Nova builds and hides.",
      examples: ["Nova is in the tree house"],
      scope: "person",
    });
    const ownRow = db.select().from(discretionTopicEntries).where(eqId(personalId)).get();
    expect(ownRow?.status).toBe("approved");
    expect(ownRow?.personId).toBe("person-nova");
    expect(personalTopics("person-nova").some((t) => t.id === "nova-s-tree-house")).toBe(true);
    expect(personalTopics("person-sage")).toEqual([]);
    expect(topicsFor("person-nova").some((t) => t.id === "nova-s-tree-house")).toBe(true);
    expect(topicsFor("person-sage").some((t) => t.id === "nova-s-tree-house")).toBe(false);
    // The household addition reaches everyone.
    expect(topicsFor("person-sage").some((t) => t.id === "boat-refit-budget")).toBe(true);

    // Rejection ends the same way, with status rejected.
    const otherId = proposeTopic(marlow, { name: "Garden rota", description: "Who waters what.", examples: [], scope: "household" });
    expect(rejectTopic(sage, otherId)).toBe(true);
    expect(db.select().from(discretionTopicEntries).where(eqId(otherId)).get()?.status).toBe("rejected");
    expect(activeHouseholdTopics().some((t) => t.id === "garden-rota")).toBe(false);
  });

  test("a shipped topic removed by an admin adult is gone for adults but still there for a child", () => {
    expect(removeShippedTopic(marlow, "sexual-content")).toEqual({ ok: false, reason: expect.stringContaining("admin") });
    expect(removeShippedTopic(sage, "no-such-topic").ok).toBe(false);

    expect(removeShippedTopic(sage, "sexual-content")).toEqual({ ok: true });
    const removal = db.select().from(discretionTopicEntries).all().find((row) => row.topicJson.includes("removes"));
    expect(removal?.scope).toBe("household");
    expect(removal?.status).toBe("approved");
    expect(JSON.parse(removal!.topicJson)).toEqual({ removes: "sexual-content" });

    expect(topicsFor("person-sage").some((t) => t.id === "sexual-content")).toBe(false);
    expect(topicsFor("person-sage", { listenerBand: "adult" }).some((t) => t.id === "sexual-content")).toBe(false);
    expect(topicsFor("person-sage", { listenerBand: "child" }).some((t) => t.id === "sexual-content")).toBe(true);
    expect(topicsFor("person-sage", { listenerBand: "teen" }).some((t) => t.id === "sexual-content")).toBe(true);
    // The shipped list itself is never edited.
    expect(activeHouseholdTopics().some((t) => t.id === "sexual-content")).toBe(false);
  });

  test("removal rules refuse a minor topic, a never-kept topic, a crisis id and a non-admin actor", () => {
    // intimate-content-minor: applies_to includes minor.
    const minor = removeShippedTopic(sage, "intimate-content-minor");
    expect(minor.ok).toBe(false);
    if (!minor.ok) expect(minor.reason).toMatch(/minor/i);

    // passwords-codes: default never_keep.
    const neverKept = removeShippedTopic(sage, "passwords-codes");
    expect(neverKept.ok).toBe(false);
    if (!neverKept.ok) expect(neverKept.reason).toMatch(/never-kept/i);

    // grades-school covers minors, so it is refused on the minor rule too.
    expect(removeShippedTopic(sage, "grades-school").ok).toBe(false);

    // A crisis id is refused whatever its shape.
    const crisisId = proposeTopic(sage, { name: "Crisis plan", description: "What to do in a crisis.", examples: [], scope: "household" });
    expect(approveTopic(sage, crisisId)).toBe(true);
    const crisis = removeShippedTopic(sage, "crisis-plan");
    expect(crisis.ok).toBe(false);
    if (!crisis.ok) expect(crisis.reason).toMatch(/crisis/i);

    // A plain judge-default topic with no minor coverage is allowed for an admin adult.
    const judgeTopic = removeShippedTopic(sage, "thought-unobserved");
    expect(judgeTopic).toEqual({ ok: true });
    expect(topicsFor("person-sage").some((t) => t.id === "thought-unobserved")).toBe(false);
    addMemory("mem1-crisis");
    expect(db.select().from(memoryRecords).all().length).toBe(1);
  });
});