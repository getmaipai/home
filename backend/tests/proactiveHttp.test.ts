// W3-B2 / MN1 person-level check: what an adult and a teen see and can do
// through the real settings and privacy routes for reply alerts and the
// morning note.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { linkedAccounts } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

type Setting = { key: string; value: unknown };
const AT = "2026-11-06T12:00:00.000Z";

async function setup() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const make = async (name: string, role: string) => {
    const res = await owner.post("/api/people", { displayName: name, role, ...(role === "adult" ? { secret: "0000" } : {}) });
    const { id } = (await res.json()) as { id: string };
    const client = new TestClient();
    if (role === "adult") await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    else await client.post("/api/auth/select", { personId: id });
    return { id, client };
  };
  return { owner, adult: await make("Willow", "adult"), teen: await make("Marlow", "teen") };
}
const list = async (c: TestClient, id: string) => (await (await c.get(`/api/settings?scope=${encodeURIComponent(`person:${id}`)}`)).json()) as Setting[];
const put = (c: TestClient, id: string, key: string, value: unknown) => c.put("/api/settings", { scope: `person:${id}`, key, value });

test("an adult sees both switches off, turns them on, and the privacy page names what is read", async () => {
  const { adult } = await setup();
  const before = await list(adult.client, adult.id);
  expect(before.find((s) => s.key === "mail.reply_alerts")?.value).toBe(false);
  expect(before.find((s) => s.key === "brief.morning.enabled")?.value).toBe(false);
  expect((await put(adult.client, adult.id, "mail.reply_alerts", true)).status).toBe(200);
  expect((await put(adult.client, adult.id, "brief.morning.enabled", true)).status).toBe(200);
  const after = await list(adult.client, adult.id);
  expect(after.find((s) => s.key === "mail.reply_alerts")?.value).toBe(true);
  expect(after.find((s) => s.key === "brief.morning.enabled")?.value).toBe(true);

  db.insert(linkedAccounts).values({ id: "acct-1", personId: adult.id, provider: "fastmail", account: "willow@example.com", auth: "password", verbs: ["mail_read"], grantedScopes: [], status: "active", secretEncrypted: "x", createdAt: AT, provenance: "test", hlc: "1:0:testnode", updatedAt: AT }).run();
  const res = await adult.client.get("/api/privacy");
  expect(res.status).toBe(200);
  const text = JSON.stringify(await res.json());
  expect(text).toContain("Morning note");
  expect(text).toContain("Reply alerts");
  expect(text).not.toContain("willow@example.com");
});

test("a teen is not shown reply alerts, and a stored value there starts no check", async () => {
  const { teen } = await setup();
  const keys = (await list(teen.client, teen.id)).map((s) => s.key);
  expect(keys).not.toContain("mail.reply_alerts");
  const { replyAlertsAllowed } = await import("@/lib/accounts/proactiveWiring");
  const { morningNoteChecks } = await import("@/lib/accounts/morningNote");
  await put(teen.client, teen.id, "mail.reply_alerts", true);
  await put(teen.client, teen.id, "brief.morning.enabled", true);
  const { people } = await import("@/db/schema");
  const row = db.select().from(people).all().find((p) => p.id === teen.id)!;
  expect(replyAlertsAllowed(row)).toBe(false);
  expect(morningNoteChecks({ allowsBackground: () => true }).length).toBe(0);
});
