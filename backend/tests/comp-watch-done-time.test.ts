// A watch row on a companion's standing-work tab dates itself by its last read, not by when it was created.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { checkDueWatches, confirmWatch, createWatch, type WatchRow } from "@/lib/priceWatch/watch";
import { companionStandingWork } from "@/lib/companionStandingWork";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

const page = (price: number) => `<meta property="product:price:amount" content="${price}"><meta property="product:price:currency" content="USD">`;

test("a reached watch's updated_at is the read that reached it, created_at stays", async () => {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const row = (await createWatch(person.id, { url: "https://example.com/kettle", below: 30, label: "Kettle" }, async () => page(40), "lively-adult")) as WatchRow;
  await confirmWatch(person.id, row.id);
  const clock = new Date(Date.parse(row.createdAt) + 7 * 3_600_000);
  expect(await checkDueWatches(async () => page(25), clock)).toBe(1);
  const [shown] = companionStandingWork(person.id, "lively-adult");
  expect(shown).toMatchObject({ kind: "watch", state: "done", created_at: row.createdAt, updated_at: clock.toISOString() });
});
