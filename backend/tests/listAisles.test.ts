import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { addItem, editItem, findOrCreateStandingList, getList } from "@/lib/lists";
import { __setAisleCompleterForTests, queueAisleSort } from "@/lib/listAisles";

let asked: string[][] = [];

function sage() {
  const now = new Date().toISOString();
  const id = newPersonId();
  db.insert(people).values({ id, displayName: "Sage", role: "owner", enabled: true, source: "hub", avatarSeed: "sage", createdAt: now, updatedAt: now, hlc: nextHlc() } as typeof people.$inferInsert).run();
  return { id, role: "owner" };
}

describe("shopping aisles", () => {
  beforeEach(() => {
    resetDb();
    asked = [];
    __setAisleCompleterForTests(async (messages) => {
      const items = (JSON.parse(messages[1]!.content as string) as { items: string[] }).items;
      asked.push(items);
      return { ok: true, text: JSON.stringify({ aisles: items.map((text) => (text === "milk" ? "dairy_eggs" : "other")) }) };
    });
  });
  afterEach(() => __setAisleCompleterForTests(null));

  test("an added item is sorted, and a person's choice is kept and used again", async () => {
    const actor = sage();
    const list = findOrCreateStandingList("shopping");
    const added = addItem(actor, list.id, { text: "milk" });
    if (!added.ok) throw new Error(added.error);
    await queueAisleSort(list.id);
    const sorted = getList(actor, list.id);
    if (!sorted.ok) throw new Error(sorted.error);
    expect(sorted.value.items[0]).toMatchObject({ aisle: "dairy_eggs", aisle_by: "model" });
    editItem(actor, list.id, sorted.value.items[0]!.id, { aisle: "drinks", done: true });
    addItem(actor, list.id, { text: "Milk" });
    await queueAisleSort(list.id);
    const after = getList(actor, list.id);
    if (!after.ok) throw new Error(after.error);
    expect(after.value.items.map((item) => [item.aisle, item.aisle_by])).toEqual([["drinks", "person"], ["drinks", "person"]]);
    expect(asked).toEqual([["milk"]]);
  });

  test("an engine that is away leaves the item unsorted", async () => {
    __setAisleCompleterForTests(async () => ({ ok: false, unavailable: true }));
    const actor = sage();
    const list = findOrCreateStandingList("shopping");
    addItem(actor, list.id, { text: "milk" });
    await queueAisleSort(list.id);
    const out = getList(actor, list.id);
    expect(out.ok && out.value.items[0]!.aisle).toBeFalsy();
  });
});
