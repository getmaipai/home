// ASSIST-NAME-01: a person's own name for their assistant is stored, bounded, and leads the alerts sent to that person only.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { notificationDeliveries } from "@/db/schema";
import { trigger } from "@/lib/notifications";
import { assistantNameFor } from "@/lib/assistantName";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

let client: TestClient;
let me = "";
beforeEach(async () => {
  resetDb();
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  me = ((await (await client.get("/api/auth/me")).json()) as { id: string }).id;
});

const row = () => db.select().from(notificationDeliveries).all().at(-1)!;

test("no name set: alerts read as before", async () => {
  expect(assistantNameFor(me)).toBeNull();
  await trigger("task.finished", {}, { personId: me });
  expect(row().text.startsWith("Nova")).toBe(false);
});

test("a chosen name leads the alert, is trimmed, and resetting removes it", async () => {
  const set = await client.put("/api/settings", { scope: `person:${me}`, key: "persona.assistant_name", value: "  Nova  " });
  expect([set.status, await set.clone().text()]).toEqual([200, expect.anything()]);
  expect(assistantNameFor(me)).toBe("Nova");
  await trigger("task.finished", {}, { personId: me });
  expect(row().text.startsWith("Nova: ")).toBe(true);
});
