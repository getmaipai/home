import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { replyAlertsAllowed } from "@/lib/accounts/proactiveWiring";
import { listValues, setValue } from "@/lib/settings";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const AT = "2026-11-06T12:00:00.000Z";
function person(id: string, role: "owner" | "teen" | "child" | "guest"): void {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
}
const row = (id: string) => db.select().from(people).all().find((p) => p.id === id)!;
const listed = (id: string) => { const r = listValues(row(id), `person:${id}`); return r.ok && r.value.some((s) => s.key === "mail.reply_alerts"); };

beforeEach(() => {
  resetDb(); db.delete(people).run();
  person("person-owner0000001", "owner"); person("person-teen00000001", "teen"); person("person-child0000001", "child"); person("person-guest0000001", "guest");
});

test("adults have reply alerts; a teen or child has neither the alerts nor the switch until an admin allows it", () => {
  expect(replyAlertsAllowed(row("person-owner0000001"))).toBe(true);
  expect(listed("person-owner0000001")).toBe(true);
  for (const id of ["person-teen00000001", "person-child0000001"]) {
    expect(replyAlertsAllowed(row(id))).toBe(false);
    expect(listed(id)).toBe(false);
    // The person cannot allow themself.
    expect(setValue(row(id), `person:${id}`, "access.reply_alerts", true).ok).toBe(false);
    expect(setValue(row("person-owner0000001"), `person:${id}`, "access.reply_alerts", true).ok).toBe(true);
    expect(replyAlertsAllowed(row(id))).toBe(true);
    expect(listed(id)).toBe(true);
  }
  expect(replyAlertsAllowed(row("person-guest0000001"))).toBe(false);
});

// Refusal at the real route: a teen or child cannot switch on reply alerts or the morning note (stricter only), nothing is stored.
type Setting = { key: string; value: unknown };
async function household() {
  resetDb();
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const make = async (name: string, role: string) => {
    const { id } = (await (await owner.post("/api/people", { displayName: name, role, ...(role === "adult" || role === "admin" ? { secret: "0000" } : {}) })).json()) as { id: string };
    const client = new TestClient();
    if (role === "adult" || role === "admin") await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    else await client.post("/api/auth/select", { personId: id });
    return { id, client };
  };
  return { owner, adult: await make("Willow", "adult"), admin: await make("Atlas", "admin"), teen: await make("Marlow", "teen"), child: await make("Pippa", "child"), guest: await make("Rover", "guest") };
}
const putKey = (c: TestClient, id: string, key: string, value: unknown) => c.put("/api/settings", { scope: `person:${id}`, key, value });
const stored = (id: string, key: string) => db.$client.query("select value from settings_values where scope = ? and key = ?").get(`person:${id}`, key);

for (const key of ["mail.reply_alerts", "brief.morning.enabled"]) {
  for (const band of ["teen", "child"] as const) {
    test(`a ${band} is refused ${key} in plain words, nothing stored, and the owner cannot set it for them either`, async () => {
      const h = await household();
      const who = h[band];
      const res = await putKey(who.client, who.id, key, true);
      expect(res.status).toBe(403);
      const text = ((await res.json()) as { error: string }).error;
      expect(text).toContain("grown-up");
      expect(stored(who.id, key)).toBeNull();
      expect((await putKey(h.owner, who.id, key, true)).status).toBe(403);
      expect(stored(who.id, key)).toBeNull();
      const list = await who.client.get(`/api/settings?scope=${encodeURIComponent(`person:${who.id}`)}`);
      expect(list.status).toBe(200);
      expect(((await list.json()) as Setting[]).some((s) => s.key === key && s.value === true)).toBe(false);
    });
  }
  test(`a guest is refused ${key} and nothing is stored`, async () => {
    const { guest } = await household();
    expect((await putKey(guest.client, guest.id, key, true)).status).not.toBe(200);
    expect(stored(guest.id, key)).toBeNull();
  });
  test(`an adult and an admin each set ${key} for themselves`, async () => {
    const { adult, admin } = await household();
    for (const who of [adult, admin]) {
      expect((await putKey(who.client, who.id, key, true)).status).toBe(200);
      expect(stored(who.id, key)).not.toBeNull();
    }
  });
}

test("where an admin allowed reply alerts for a teen, the teen's own switch still works; the morning note stays refused", async () => {
  const { owner, teen } = await household();
  expect((await owner.put("/api/settings", { scope: `person:${teen.id}`, key: "access.reply_alerts", value: true })).status).toBe(200);
  expect((await putKey(teen.client, teen.id, "mail.reply_alerts", true)).status).toBe(200);
  expect((await putKey(teen.client, teen.id, "brief.morning.enabled", true)).status).toBe(403);
  expect(stored(teen.id, "brief.morning.enabled")).toBeNull();
});
