// LIST-CHECKOFF-01: whoever asked is told when someone else checks off a household list item.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries } from "@/db/schema";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { addItem, createList, editItem } from "@/lib/lists";
import { setValue } from "@/lib/settings";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
});

const sent = () => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "list.checked_off")).all();
const optIn = (person: { id: string }) => expect(setValue(people.owner, `person:${person.id}`, "lists.tell_checked_off", true).ok).toBe(true);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function shopping(scope: "household" | "person" = "household") {
  const made = createList(people.owner, { kind: "custom", title: "Hardware", scope });
  if (!made.ok || !made.value) throw new Error("setup");
  let list = made.value;
  for (const text of ["nails", "glue"]) {
    const added = addItem(people.owner, list.id, { text });
    if (!added.ok || !added.value) throw new Error("setup");
    list = added.value;
  }
  return list;
}

test("the opted-in person hears once an hour, with the list name and not the item", async () => {
  optIn(people.owner);
  optIn(people.child);
  const list = shopping();
  editItem(people.child, list.id, list.items[0]!.id, { done: true });
  editItem(people.child, list.id, list.items[1]!.id, { done: true });
  await settle();
  expect(sent().map((row) => row.recipientId)).toEqual([people.owner.id]);
  expect(sent()[0]!.text).toContain("Hardware");
  expect(sent()[0]!.text).not.toContain("nails");
});

test("off by default, and a person's own list tells nobody", async () => {
  const list = shopping();
  editItem(people.child, list.id, list.items[0]!.id, { done: true });
  optIn(people.child);
  const own = shopping("person");
  editItem(people.owner, own.id, own.items[0]!.id, { done: true });
  await settle();
  expect(sent()).toHaveLength(0);
});
