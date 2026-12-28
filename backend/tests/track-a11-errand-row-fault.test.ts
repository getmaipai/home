// One errand whose step throws before its own error handling never stops the tick for the others, and says so on that errand.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

test("a throwing row among good rows: the good rows still step, the bad one is marked failed in plain words", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const a = await createErrand(person.id, "Find a robot vacuum under 300 and call to ask which.");
  const b = await createErrand(person.id, "Find a desk lamp under 40 and call to ask which.");
  if (typeof a === "string" || typeof b === "string") throw new Error("create failed");
  let allowedCalls = 0, searches = 0;
  const deps: ErrandDeps = {
    allowed: async () => { if (++allowedCalls === 1) throw new Error("gate exploded"); return true; },
    search: async () => { searches++; return [{ title: "Lamp A", url: "https://example.com/a", text: "29" }, { title: "Lamp B", url: "https://example.com/b", text: "39" }]; },
    compare: async () => [],
  };
  await runDueErrands(deps);
  const rows = listErrands(person.id);
  const failed = rows.filter((r) => r.status === "failed");
  expect(failed).toHaveLength(1);
  expect(failed[0]!.error).toBe("A step did not work. Start it again to retry.");
  expect(searches).toBe(1);
});
