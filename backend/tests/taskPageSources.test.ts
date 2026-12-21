import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people, errands } from "@/db/schema";
import { TestClient } from "./client";
import { createErrand } from "@/lib/errands/errand";

beforeEach(() => resetDb());

test("one task lists the pages it read, web links only and never their text", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  await client.post("/api/auth/verify-secret", { personId: db.select().from(people).get()!.id, secret: "correcthorse" });
  const person = db.select().from(people).get()!;
  const made = await createErrand(person.id, "Research attic insulation");
  if (typeof made === "string") throw new Error(made);
  db.update(errands).set({ found: [{ title: "Guide", url: "https://example.com/a", text: "SECRET-PAGE-TEXT" }, { title: "Bad", url: "javascript:alert(1)", text: "x" }] }).run();
  const res = await client.get(`/api/errands/${made.id}`);
  const body = await res.json() as { sources?: { title: string; url: string }[] };
  expect(body.sources).toEqual([{ title: "Guide", url: "https://example.com/a" }]);
  expect(JSON.stringify(body)).not.toContain("SECRET-PAGE-TEXT");
});
