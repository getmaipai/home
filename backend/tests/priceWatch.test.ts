// PRICEWATCH-01: a watch reads the page's stated price, waits for the person to confirm it, then tells them once when it drops.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { listPending } from "@/lib/notifications";
import { checkDueWatches, createWatch, confirmWatch, listWatches, removeWatch } from "@/lib/priceWatch/watch";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

const page = (price: number) => `<meta property="product:price:amount" content="${price}"><meta property="product:price:currency" content="USD">`;

async function sage() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}

const later = (hours: number) => new Date(Date.now() + hours * 3_600_000);

test("confirm, then one alert when the price drops to the number", async () => {
  const { person } = await sage();
  const row = await createWatch(person.id, { url: "https://example.com/kettle", below: 30, label: "Kettle" }, async () => page(40));
  if (row === "full") throw new Error("full");
  expect(row.status).toBe("confirming");
  expect(await checkDueWatches(async () => page(10), later(7))).toBe(0); // nothing is compared before the person confirms
  expect((await confirmWatch(person.id, row.id))?.status).toBe("watching");
  expect(await checkDueWatches(async () => page(25), later(1))).toBe(0);
  expect(await checkDueWatches(async () => page(25), later(7))).toBe(1);
  await checkDueWatches(async () => page(24), later(14));
  const alerts = listPending(person).filter((n) => n.typeId === "watch.triggered");
  expect(alerts.length).toBe(1);
  expect(alerts[0]!.text).toContain("USD 25");
});

test("three failed reads mark it stuck and say so; removing it forgets the address", async () => {
  const { person } = await sage();
  const row = await createWatch(person.id, { url: "https://example.com/kettle", below: 30 }, async () => page(40));
  if (row === "full") throw new Error("full");
  await confirmWatch(person.id, row.id);
  for (const hours of [7, 14, 21]) await checkDueWatches(async () => "<p>$1</p>", later(hours));
  expect(listWatches(person.id)[0]!.status).toBe("stuck");
  expect(listPending(person).some((n) => n.typeId === "watch.stuck")).toBe(true);
  expect(removeWatch(person.id, row.id)).toBe(true);
  expect(listWatches(person.id)).toEqual([]);
});

test("a child cannot use it, and an address that is not https is refused", async () => {
  const { client } = await sage();
  expect((await client.post("/api/price-watches", { url: "http://example.com/x", below: 1 })).status).toBe(400);
  const made = await (await client.post("/api/people", { displayName: "Pippa", role: "child", secret: "0000" })).json() as { id: string };
  const child = new TestClient();
  await child.post("/api/auth/verify-secret", { personId: made.id, secret: "0000" });
  expect((await child.get("/api/price-watches")).status).toBe(403);
});

test("a watch is left alone once its owner is no longer an adult", async () => {
  const { person } = await sage();
  const row = await createWatch(person.id, { url: "https://example.com/kettle", below: 30 }, async () => page(40));
  if (row === "full") throw new Error("full");
  await confirmWatch(person.id, row.id);
  db.update(people).set({ role: "teen" }).where(eq(people.id, person.id)).run();
  expect(await checkDueWatches(async () => page(1), later(7))).toBe(0);
});
