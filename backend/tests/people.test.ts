import { describe, expect, test, beforeEach } from "bun:test";
import { Person } from "@maipai/spec/gen/ts/person.js";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { sqlite, db } from "@/db";
import { passkeyCredentials, devices, deviceTokens, totpSecrets, people, biometricPrints, projects, lists, commands, notificationDeliveries, notificationHolds, replyConstraints, musicJobs, memoryRecords, pendingMemoryWork, deviceCommands, codingTokenUsage } from "@/db/schema";
import { newPersonId, newBiometricPrintId } from "@/lib/id";
import { remember } from "@/lib/memory";
import { logTurn, resolveOrCreateConversation } from "@/lib/conversationHistory";
import { setValue } from "@/lib/settings";
import { scheduleJob } from "@/lib/scheduler";
import { createArtifact } from "@/lib/artifacts";
import { createJob } from "@/lib/jobs";
import { compareHlc } from "@/lib/hlc";
import { projectsDir } from "@/lib/paths";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { PersonRow } from "@/types";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { openLocalRuleStore } from "@/lib/accounts/mailRulesStore";
import { MAIL_VIPS_KEY } from "@/settings/mailSendKeys";
import { mailLocalRules } from "@/db/schema";

/** The real PersonRow for someone already created through the API, so
 * these tests drive lib functions the same way a request would rather
 * than hand-building a person shape. */
function toPersonRow(id: string): PersonRow {
  return sqlite.query("SELECT * FROM people WHERE id = ?").get(id) as unknown as PersonRow;
}

function countRows(table: string, column: string, value: string): number {
  return (sqlite.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(value) as { n: number }).n;
}

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
});

async function ownerClient(): Promise<TestClient> {
  const client = new TestClient();
  const res = await client.post("/api/auth/setup", {
    displayName: "Sage",
    secret: "correcthorse",
  });
  expect(res.status).toBe(201);
  return client;
}

describe("creating people", () => {
  test("guest controls determine the roster band, and a guest made without a choice gets child controls", async () => {
    const owner = await ownerClient();
    const missing = await owner.post("/api/people", { displayName: "Visitor", role: "guest" });
    expect(missing.status).toBe(201);
    expect(await missing.json()).toMatchObject({ controls: "child", age_band: "child" });
    const teen = await owner.post("/api/people", { displayName: "Visitor Teen", role: "guest", controls: "teen" });
    expect(teen.status).toBe(201);
    expect(await teen.json()).toMatchObject({ controls: "teen", age_band: "teen" });
    const child = await owner.post("/api/people", { displayName: "Visitor Child", role: "guest", controls: "child" });
    expect(child.status).toBe(201);
    expect(await child.json()).toMatchObject({ controls: "child", age_band: "child" });
    expect((await owner.post("/api/people", { displayName: "Not guest", role: "adult", secret: "1234", controls: "teen" })).status).toBe(400);
  });

  test("owner can create any role, including another owner", async () => {
    const owner = await ownerClient();
    for (const role of ["owner", "admin", "adult", "teen", "child", "guest"]) {
      const needsSecret = role === "owner" || role === "admin" || role === "adult";
      const res = await owner.post("/api/people", {
        displayName: `Test ${role}`,
        role,
        ...(role === "guest" ? { controls: "teen" } : {}),
        secret: needsSecret ? "correcthorse2" : undefined,
      });
      expect(res.status).toBe(201);
    }
  });

  test("a created person's roster shape validates against the spec, minus birthdate", async () => {
    const owner = await ownerClient();
    const res = await owner.post("/api/people", { displayName: "Bramble", role: "child" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.age_band).toBe("child");
    // Never returned by this API surface (3.1: birthdate is core-only).
    expect(body.birthdate).toBeUndefined();
    // Filling it back in with null (its schema default) must still satisfy
    // Person, proving nothing else drifted from the spec shape.
    const { age_band: _ageBand, ...personFields } = body;
    expect(() => Person.parse({ ...personFields, birthdate: null })).not.toThrow();
  });

  // Step 10 (session-a-intelligence.md): "every write sets a monotonic
  // hlc." Real compareHlc(), not a lexical/string comparison - hlc's own
  // wall_ms:counter:node shape isn't lexically sortable once digit
  // lengths differ.
  test("successive person creations get monotonically increasing hlcs", async () => {
    const owner = await ownerClient();
    const first = (await (await owner.post("/api/people", { displayName: "Bramble", role: "child" })).json()) as { hlc: string };
    const second = (await (await owner.post("/api/people", { displayName: "Clover", role: "child" })).json()) as { hlc: string };
    expect(compareHlc(second.hlc, first.hlc)).toBeGreaterThan(0);
  });

  test("a profile edit (PATCH) advances the person's own hlc", async () => {
    const owner = await ownerClient();
    const created = (await (await owner.post("/api/people", { displayName: "Bramble", role: "child" })).json()) as {
      id: string;
      hlc: string;
    };
    const patched = (await (
      await owner.request(`/api/people/${created.id}`, { method: "PATCH", body: { nickname: "Bee" } })
    ).json()) as { hlc: string };
    expect(compareHlc(patched.hlc, created.hlc)).toBeGreaterThan(0);
  });

  test("admin cannot create another admin or an owner", async () => {
    const owner = await ownerClient();
    const adminRes = await owner.post("/api/people", {
      displayName: "Nova",
      role: "admin",
      secret: "correcthorse2",
    });
    expect(adminRes.status).toBe(201);
    const admin = (await adminRes.json()) as { id: string };

    const adminClient = new TestClient();
    const login = await adminClient.post("/api/auth/verify-secret", {
      personId: admin.id,
      secret: "correcthorse2",
    });
    expect(login.status).toBe(200);

    const tryAdmin = await adminClient.post("/api/people", {
      displayName: "Marlow",
      role: "admin",
      secret: "correcthorse3",
    });
    expect(tryAdmin.status).toBe(403);

    const tryOwner = await adminClient.post("/api/people", {
      displayName: "Marsh",
      role: "owner",
      secret: "correcthorse3",
    });
    expect(tryOwner.status).toBe(403);

    const tryChild = await adminClient.post("/api/people", {
      displayName: "Rover",
      role: "child",
    });
    expect(tryChild.status).toBe(201);
  });

  test("non-admin roles cannot create people at all", async () => {
    const owner = await ownerClient();
    const childRes = await owner.post("/api/people", { displayName: "Bramble", role: "child" });
    const child = (await childRes.json()) as { id: string };

    const childClient = new TestClient();
    await childClient.post("/api/auth/select", { personId: child.id });

    const res = await childClient.post("/api/people", { displayName: "Quill", role: "guest" });
    expect(res.status).toBe(403);
  });

  test("owner, admin, and adult profiles without a secret are refused", async () => {
    const owner = await ownerClient();
    for (const role of ["owner", "admin", "adult"]) {
      const res = await owner.post("/api/people", { displayName: `No secret ${role}`, role });
      expect(res.status).toBe(400);
    }
  });

  test("an invalid role is refused", async () => {
    const owner = await ownerClient();
    const res = await owner.post("/api/people", { displayName: "Quill", role: "superuser" });
    expect(res.status).toBe(400);
  });

  test("every role can be created without a birthdate and ignores legacy input", async () => {
    const owner = await ownerClient();
    const roles = ["child", "teen", "adult", "guest", "admin", "owner"] as const;
    for (const role of roles) {
      const needsSecret = role === "adult" || role === "admin" || role === "owner";
      const res = await owner.post("/api/people", {
        displayName: `No birthdate ${role}`,
        role,
        ...(needsSecret ? { secret: "1234" } : {}),
        ...(role === "guest" ? { controls: "teen" } : {}),
      });
      expect(res.status).toBe(201);
      const body = await res.json() as { id: string; age_band: string };
      expect(body.age_band).toBe(role === "child" || role === "teen" ? role : role === "guest" ? "teen" : "adult");
      expect(db.select().from(people).all().find((p) => p.id === body.id)!.birthdate).toBeNull();
    }

    // The legacy field is ignored for every shape it historically took.
    // One credential-free role exercises those input variants without
    // repeating argon2id work that does not affect the birthdate behavior.
    for (const legacy of [{}, { birthdate: "1990-01-01" }, { birthdate: "2099-01-01" }, { birthdate: "not-a-date" }, { birthdate: 12 }]) {
      const res = await owner.post("/api/people", { displayName: "Legacy child", role: "child", ...legacy });
      expect(res.status).toBe(201);
      const body = await res.json() as { id: string; age_band: string };
      expect(body.age_band).toBe("child");
      expect(db.select().from(people).all().find((p) => p.id === body.id)!.birthdate).toBeNull();
    }
  });

  test("ignored legacy input never corrupts the roster for later reads", async () => {
    const owner = await ownerClient();
    await owner.post("/api/people", {
      displayName: "Bramble",
      role: "child",
      birthdate: "not-a-date",
    });
    const res = await owner.get("/api/people");
    expect(res.status).toBe(200);
  });
});

describe("listing people", () => {
  test("any signed-in person can see the household roster", async () => {
    const owner = await ownerClient();
    await owner.post("/api/people", { displayName: "Bramble", role: "child" });

    const res = await owner.get("/api/people");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(2);
    expect(body.every((p) => !("birthdate" in p))).toBe(true);
  });
});

// Helpers for the edit/delete blocks below, in the same shape the tests
// above already use inline (POST /api/people to create, then
// select/verify-secret to act as that person).
async function ownerSession(): Promise<TestClient> {
  return ownerClient();
}

async function addPerson(
  client: TestClient,
  displayName: string,
  role: string,
  secret?: string,
): Promise<{ id: string }> {
  const res = await client.post("/api/people", { displayName, role, secret, ...(role === "guest" ? { controls: "teen" } : {}) });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

async function sessionFor(personId: string, secret?: string): Promise<TestClient> {
  const client = new TestClient();
  if (secret) {
    await client.post("/api/auth/verify-secret", { personId, secret });
  } else {
    await client.post("/api/auth/select", { personId });
  }
  return client;
}

// Editing and deleting a person (2026-09-05). The rules under test are
// the ones that decide whether a household can be taken over, locked
// out, or left holding data it was told had been erased.
describe("PATCH /api/people/:id", () => {
  test("guests cannot change their own controls; an owner can set them and role changes clear them", async () => {
    const owner = await ownerClient();
    const guest = await addPerson(owner, "Visitor", "guest", "2468");
    const guestClient = await sessionFor(guest.id, "2468");
    const selfPatch = await guestClient.request(`/api/people/${guest.id}`, { method: "PATCH", body: { controls: "adult" } });
    expect(selfPatch.status).toBe(403);
    expect(await selfPatch.json()).toMatchObject({ error: "You cannot change your own controls. Ask an owner or admin." });
    const loosen = await owner.request(`/api/people/${guest.id}`, { method: "PATCH", body: { controls: "adult" } });
    expect(loosen.status).toBe(200);
    expect(await loosen.json()).toMatchObject({ controls: "adult", age_band: "adult" });
    const changeRole = await owner.request(`/api/people/${guest.id}`, { method: "PATCH", body: { role: "adult" } });
    expect(changeRole.status).toBe(200);
    expect(await changeRole.json()).toMatchObject({ role: "adult", controls: null, age_band: "adult" });
    expect(toPersonRow(guest.id).controls).toBeNull();
  });

  test("a guest cannot change or clear their own stay expiry", async () => {
    const owner = await ownerSession();
    const guest = await addPerson(owner, "Visitor", "guest");
    const guestClient = await sessionFor(guest.id);
    const res = await guestClient.request(`/api/people/${guest.id}`, { method: "PATCH", body: { guestExpiresAt: null } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe(NOT_AVAILABLE_HERE);
  });
  test("a new accent shows in the very next /api/auth/me read, not after the session cache expires", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");
    const childClient = await sessionFor(child.id);
    await childClient.get("/api/auth/me"); // warms the cached session row
    const res = await childClient.request(`/api/people/${child.id}`, { method: "PATCH", body: { accent: "violet" } });
    expect(res.status).toBe(200);
    const me = (await (await childClient.get("/api/auth/me")).json()) as { accent: string | null };
    expect(me.accent).toBe("violet");
  });

  test("anyone may edit their own name and nickname", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");
    const childClient = await sessionFor(child.id);

    const res = await childClient.request(`/api/people/${child.id}`, {
      method: "PATCH",
      body: { displayName: "Bram", nickname: "Bee" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { display_name: string; nickname: string };
    expect(body.display_name).toBe("Bram");
    expect(body.nickname).toBe("Bee");
  });

  // PEOPLE-PROFILE-01: bio/accent are self-service fields (canManage()'s
  // same "anyone may edit their own" rule the test above already covers
  // for name/nickname) - the profile page's own Edit dialog is the real
  // caller, this is the route contract it depends on.
  test("anyone may set their own bio and accent", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");
    const childClient = await sessionFor(child.id);

    const res = await childClient.request(`/api/people/${child.id}`, {
      method: "PATCH",
      body: { bio: "Likes dinosaurs", accent: "teal" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { bio: string; accent: string };
    expect(body.bio).toBe("Likes dinosaurs");
    expect(body.accent).toBe("teal");
  });

  test("an unknown accent is refused", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");
    const childClient = await sessionFor(child.id);

    const res = await childClient.request(`/api/people/${child.id}`, {
      method: "PATCH",
      body: { accent: "chartreuse" },
    });
    expect(res.status).toBe(400);
  });

  // A parent (owner/admin) may write a child's bio too - person.schema.
  // json's own field description: "in the person's own words or (for a
  // child) a parent's" - not a loophole, the documented case.
  test("an owner may set a child's bio on their behalf", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");

    const res = await ownerClient.request(`/api/people/${child.id}`, {
      method: "PATCH",
      body: { bio: "Loves dinosaurs, from Mom" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { bio: string };
    expect(body.bio).toBe("Loves dinosaurs, from Mom");
  });

  test("a child's birthdate input is ignored while localOnly remains protected", async () => {
    const owner = await ownerSession();
    const child = await addPerson(owner, "Bramble", "child");
    const client = await sessionFor(child.id);
    const res = await client.request(`/api/people/${child.id}`, { method: "PATCH", body: { birthdate: "1990-01-01", displayName: "Clover" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ display_name: "Clover", role: "child", age_band: "child" });
    expect(db.select().from(people).all().find((p) => p.id === child.id)!.birthdate).toBeNull();
    expect((await client.request(`/api/people/${child.id}`, { method: "PATCH", body: { localOnly: true } })).status).toBe(403);
  });

  test("an owner can change localOnly while legacy birthdate input is ignored", async () => {
    const owner = await ownerSession();
    const { id } = await (await owner.get("/api/auth/me")).json() as { id: string };
    const res = await owner.request(`/api/people/${id}`, { method: "PATCH", body: { birthdate: "1980-01-01", localOnly: true } });
    expect(res.status).toBe(200);
    expect(db.select().from(people).all().find((p) => p.id === id)!).toMatchObject({ birthdate: null, localOnly: true });
  });

  test("a child cannot edit somebody else's profile", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");
    const other = await addPerson(ownerClient, "Clover", "teen");
    const childClient = await sessionFor(child.id);

    const res = await childClient.request(`/api/people/${other.id}`, {
      method: "PATCH",
      body: { displayName: "Hacked" },
    });
    expect(res.status).toBe(403);
  });

  // The takeover hole, closed at the same ladder POST already uses.
  test("an admin cannot edit another admin or the owner", async () => {
    const ownerClient = await ownerSession();
    const admin = await addPerson(ownerClient, "Marlow", "admin", "adminpin1");
    const admin2 = await addPerson(ownerClient, "Nadia", "admin", "adminpin2");
    const adminClient = await sessionFor(admin.id, "adminpin1");

    expect(
      (await adminClient.request(`/api/people/${admin2.id}`, { method: "PATCH", body: { displayName: "x" } })).status,
    ).toBe(403);
    const ownerId = ((await (await ownerClient.get("/api/auth/me")).json()) as { id: string }).id;
    expect(
      (await adminClient.request(`/api/people/${ownerId}`, { method: "PATCH", body: { displayName: "x" } })).status,
    ).toBe(403);
  });

  test("nobody changes their own role, not even the owner", async () => {
    const ownerClient = await ownerSession();
    const ownerId = ((await (await ownerClient.get("/api/auth/me")).json()) as { id: string }).id;
    const res = await ownerClient.request(`/api/people/${ownerId}`, {
      method: "PATCH",
      body: { role: "child" },
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/your own role/);
  });

  test("an admin cannot hand out roles at all", async () => {
    const ownerClient = await ownerSession();
    const admin = await addPerson(ownerClient, "Marlow", "admin", "adminpin1");
    const child = await addPerson(ownerClient, "Bramble", "child");
    const adminClient = await sessionFor(admin.id, "adminpin1");

    const res = await adminClient.request(`/api/people/${child.id}`, { method: "PATCH", body: { role: "adult" } });
    expect(res.status).toBe(403);
  });

  // POST already refuses to create a PIN-free owner or admin ("a
  // one-request takeover for anyone who can reach the API"). Promotion
  // has to honour the same rule or it is only enforced on one path.
  test("nobody is promoted to admin or owner without a PIN", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");

    const res = await ownerClient.request(`/api/people/${child.id}`, { method: "PATCH", body: { role: "admin" } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/PIN, password, or passkey/);
  });

  // A code review (2026-09-06) found hasSecret() (the old check backing
  // this guard) returning true for ANY personCredentials row, including
  // one that exists only to hold a passkey-only person's shared lockout
  // counter (secretHash: null) - promoting them to admin/owner without
  // ever having set a real PIN/password. Step 6 also means a passkey
  // alone should be ENOUGH for this guard ("the owner with a passkey or
  // password"), so this proves both halves: a passkey satisfies it, and
  // the lockout-only row alone (no passkey, no PIN) still does not.
  test("a passkey satisfies the promotion guard, same as a PIN/password would", async () => {
    const ownerClient = await ownerSession();
    // Issues #35/#47 made a secret required for role: "adult" through the
    // create route, which is exactly the create-time credential this test
    // needs to NOT exist - the whole point is proving a PASSKEY alone (no
    // secret at all) satisfies the promotion guard. Inserted directly,
    // the same way auth.test.ts's identical passkey-only scenario now
    // does, rather than through the now-gated route.
    const adult = { id: newPersonId() };
    const now = new Date().toISOString();
    db.insert(people)
      .values({ id: adult.id, displayName: "Marlow", role: "adult", avatarSeed: adult.id, source: "hub", createdAt: now, updatedAt: now, hlc: `${Date.now()}:0:testfix` })
      .run();
    db.insert(passkeyCredentials)
      .values({
        id: "cred-marlow",
        personId: adult.id,
        publicKey: "fake",
        counter: 0,
        transports: "[]",
        deviceType: "singleDevice",
        backedUp: false,
        name: "Marlow's passkey",
        createdAt: new Date().toISOString(),
      })
      .run();

    const res = await ownerClient.request(`/api/people/${adult.id}`, { method: "PATCH", body: { role: "admin" } });
    expect(res.status).toBe(200);
  });

  test("the owner may promote someone who does have a PIN", async () => {
    const ownerClient = await ownerSession();
    const adult = await addPerson(ownerClient, "Marlow", "adult", "theirpin1");

    const res = await ownerClient.request(`/api/people/${adult.id}`, { method: "PATCH", body: { role: "admin" } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { role: string }).role).toBe("admin");
  });

  // A whole request is refused, not half-applied: the name must not
  // change just because it was sent alongside a role that was rejected.
  test("a rejected role change does not quietly apply the rest of the edit", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");

    await ownerClient.request(`/api/people/${child.id}`, {
      method: "PATCH",
      body: { displayName: "Renamed", role: "admin" },
    });

    const roster = (await (await ownerClient.get("/api/people")).json()) as Array<{ id: string; display_name: string }>;
    expect(roster.find((p) => p.id === child.id)?.display_name).toBe("Bramble");
  });

  test("an invalid birthdate is ignored rather than written", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");

    const res = await ownerClient.request(`/api/people/${child.id}`, {
      method: "PATCH",
      body: { birthdate: "not-a-date" },
    });
    expect(res.status).toBe(200);
    expect(db.select().from(people).all().find((p) => p.id === child.id)!.birthdate).toBeNull();
    // The roster still loads, which is the real regression this guards:
    // a bad row used to crash every later GET, not just its own write.
    expect((await ownerClient.get("/api/people")).status).toBe(200);
  });
});

// INCOGNITO-07: session lock's two fields ride the roster/PATCH shape
// (routes/people.ts's withSessionLock()/RosterWithSecuritySchema), not a
// person-table column - these tests exercise the route, not settings.ts
// directly, since the route's own canManage()/isOwnerOrAdmin() pre-check
// is what actually decides who may flip it.
describe("session lock (INCOGNITO-07)", () => {
  test("defaults to off with a 5-minute timeout, visible on the roster", async () => {
    const ownerClient = await ownerSession();
    const child = await addPerson(ownerClient, "Bramble", "child");

    const roster = (await (await ownerClient.get("/api/people")).json()) as Array<{
      id: string;
      sessionLockRequired: boolean;
      sessionLockTimeoutMinutes: number;
    }>;
    const row = roster.find((p) => p.id === child.id);
    expect(row?.sessionLockRequired).toBe(false);
    expect(row?.sessionLockTimeoutMinutes).toBe(5);
  });

  // A second code review pass (low effort, before commit) caught this
  // exact gap: assertCanSetSessionLock()'s first fix refused an admin
  // setting THEIR OWN lock (getPersonRole() resolved their own id to
  // "admin", tripping the same ladder meant only for acting on someone
  // ELSE) - and routes/people.ts discarded setValue()'s result, so the
  // request returned 200 with the field silently unchanged instead of a
  // real error. Both are fixed; this proves the actual, correct behavior.
  test("an admin can set their own session lock through self-edit", async () => {
    const ownerClient = await ownerSession();
    const admin = await addPerson(ownerClient, "Marlow", "admin", "correcthorse");
    const adminClient = await sessionFor(admin.id, "correcthorse");

    const res = await adminClient.request(`/api/people/${admin.id}`, {
      method: "PATCH",
      body: { sessionLockRequired: true, sessionLockTimeoutMinutes: 10 },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessionLockRequired: boolean; sessionLockTimeoutMinutes: number };
    expect(body.sessionLockRequired).toBe(true);
    expect(body.sessionLockTimeoutMinutes).toBe(10);
  });

  test("an owner can require it for an adult, not just a child - wider reach than the generic person-scope gate", async () => {
    const ownerClient = await ownerSession();
    const adult = await addPerson(ownerClient, "Marlow", "adult", "correcthorse");

    const res = await ownerClient.request(`/api/people/${adult.id}`, {
      method: "PATCH",
      body: { sessionLockRequired: true, sessionLockTimeoutMinutes: 15 },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessionLockRequired: boolean; sessionLockTimeoutMinutes: number };
    expect(body.sessionLockRequired).toBe(true);
    expect(body.sessionLockTimeoutMinutes).toBe(15);

    const roster = (await (await ownerClient.get("/api/people")).json()) as Array<{
      id: string;
      sessionLockRequired: boolean;
      sessionLockTimeoutMinutes: number;
    }>;
    const row = roster.find((p) => p.id === adult.id);
    expect(row?.sessionLockRequired).toBe(true);
    expect(row?.sessionLockTimeoutMinutes).toBe(15);
  });

  test("an admin may require it for a child", async () => {
    const ownerClient = await ownerSession();
    const admin = await addPerson(ownerClient, "Sage", "admin", "correcthorse");
    const adminClient = await sessionFor(admin.id, "correcthorse");
    const child = await addPerson(ownerClient, "Bramble", "child");

    const res = await adminClient.request(`/api/people/${child.id}`, {
      method: "PATCH",
      body: { sessionLockRequired: true },
    });
    expect(res.status).toBe(200);
  });

  test("an adult cannot switch off a lock an admin required for them - self-edit isn't enough here", async () => {
    const ownerClient = await ownerSession();
    const adult = await addPerson(ownerClient, "Marlow", "adult", "correcthorse");
    await ownerClient.request(`/api/people/${adult.id}`, {
      method: "PATCH",
      body: { sessionLockRequired: true },
    });
    const adultClient = await sessionFor(adult.id, "correcthorse");

    const res = await adultClient.request(`/api/people/${adult.id}`, {
      method: "PATCH",
      body: { sessionLockRequired: false },
    });
    expect(res.status).toBe(403);

    const roster = (await (await ownerClient.get("/api/people")).json()) as Array<{ id: string; sessionLockRequired: boolean }>;
    expect(roster.find((p) => p.id === adult.id)?.sessionLockRequired).toBe(true);
  });

  test("a refused session-lock change does not quietly carry the rest of the request", async () => {
    const ownerClient = await ownerSession();
    const adult = await addPerson(ownerClient, "Marlow", "adult", "correcthorse");
    const adultClient = await sessionFor(adult.id, "correcthorse");

    const res = await adultClient.request(`/api/people/${adult.id}`, {
      method: "PATCH",
      body: { displayName: "Renamed", sessionLockRequired: true },
    });
    expect(res.status).toBe(403);

    const roster = (await (await ownerClient.get("/api/people")).json()) as Array<{ id: string; display_name: string; sessionLockRequired: boolean }>;
    const row = roster.find((p) => p.id === adult.id);
    expect(row?.display_name).toBe("Marlow");
    expect(row?.sessionLockRequired).toBe(false);
  });

  test("an out-of-range timeout is refused", async () => {
    const ownerClient = await ownerSession();
    const adult = await addPerson(ownerClient, "Marlow", "adult", "correcthorse");

    const res = await ownerClient.request(`/api/people/${adult.id}`, {
      method: "PATCH",
      body: { sessionLockTimeoutMinutes: 0 },
    });
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/people/:id", () => {
  test("an owner can delete a child, and they leave the roster", async () => {
    const owner = await ownerSession();
    const child = await addPerson(owner, "Bramble", "child");

    const res = await owner.request(`/api/people/${child.id}`, { method: "DELETE" });
    expect(res.status).toBe(200);

    const roster = (await (await owner.get("/api/people")).json()) as Array<{ id: string }>;
    expect(roster.some((p) => p.id === child.id)).toBe(false);
  });

  test("a child cannot delete anyone at all", async () => {
    const owner = await ownerSession();
    const child = await addPerson(owner, "Bramble", "child");
    const other = await addPerson(owner, "Clover", "teen");
    const childClient = await sessionFor(child.id);

    expect((await childClient.request(`/api/people/${other.id}`, { method: "DELETE" })).status).toBe(403);
  });

  test("an admin cannot delete another admin or the owner", async () => {
    const owner = await ownerSession();
    const admin = await addPerson(owner, "Marlow", "admin", "adminpin1");
    const admin2 = await addPerson(owner, "Nadia", "admin", "adminpin2");
    const ownerId = ((await (await owner.get("/api/auth/me")).json()) as { id: string }).id;
    const adminClient = await sessionFor(admin.id, "adminpin1");

    expect((await adminClient.request(`/api/people/${admin2.id}`, { method: "DELETE" })).status).toBe(403);
    expect((await adminClient.request(`/api/people/${ownerId}`, { method: "DELETE" })).status).toBe(403);
  });

  test("nobody deletes their own profile", async () => {
    const owner = await ownerSession();
    const ownerId = ((await (await owner.get("/api/auth/me")).json()) as { id: string }).id;

    const res = await owner.request(`/api/people/${ownerId}`, { method: "DELETE" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/your own profile/);
  });

  // A household with no owner has nobody who can promote anyone, which
  // cannot be recovered from through the UI.
  test("the household's only owner cannot be deleted", async () => {
    const owner = await ownerSession();
    const secondOwner = await addPerson(owner, "Marlow", "owner", "ownerpin2");
    const ownerId = ((await (await owner.get("/api/auth/me")).json()) as { id: string }).id;
    const secondClient = await sessionFor(secondOwner.id, "ownerpin2");

    // Two owners: deleting one is fine.
    expect((await secondClient.request(`/api/people/${ownerId}`, { method: "DELETE" })).status).toBe(200);
    // One left: they cannot be deleted, by anyone.
    const admin = await addPerson(secondClient, "Nadia", "admin", "adminpin3");
    const adminClient = await sessionFor(admin.id, "adminpin3");
    const res = await adminClient.request(`/api/people/${secondOwner.id}`, { method: "DELETE" });
    expect(res.status).toBe(403);
  });

  // COR-5 (code review, 2026-09-06): otherOwnerCount() used to be checked
  // BEFORE the writes, with nothing atomic tying the two together - two
  // owners deleting each other at the same moment could each see "the
  // other owner still exists" before either delete actually landed,
  // leaving zero owners. Fired without awaiting the first, on purpose -
  // the exact overlap the fix guards against.
  test("two owners deleting each other at the same moment leave at least one owner", async () => {
    const owner = await ownerSession();
    const secondOwner = await addPerson(owner, "Marlow", "owner", "ownerpin2");
    const ownerId = ((await (await owner.get("/api/auth/me")).json()) as { id: string }).id;
    const secondClient = await sessionFor(secondOwner.id, "ownerpin2");

    const [resA, resB] = await Promise.all([
      owner.request(`/api/people/${secondOwner.id}`, { method: "DELETE" }),
      secondClient.request(`/api/people/${ownerId}`, { method: "DELETE" }),
    ]);
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    // Exactly one succeeds; the other's target is either already gone
    // (404) or refused as the last owner (400) - either way, never both
    // succeeding.
    expect(statuses[0]).toBe(200);
    expect([400, 404]).toContain(statuses[1]!);

    const remainingOwners = (await (await owner.get("/api/people")).json()) as Array<{ id: string; role: string }>;
    expect(remainingOwners.filter((p) => p.role === "owner").length).toBeGreaterThanOrEqual(1);
  });

  // A review of the COR-5 fix (2026-09-06) found checkRoleChange()'s own
  // last-owner guard has the identical race, one function away: it runs
  // before the route's own write, so two owners demoting each other at
  // the same moment could each see "another owner still exists" before
  // either write lands.
  test("two owners demoting each other at the same moment leave at least one owner", async () => {
    const owner = await ownerSession();
    const secondOwner = await addPerson(owner, "Marlow", "owner", "ownerpin2");
    const ownerId = ((await (await owner.get("/api/auth/me")).json()) as { id: string }).id;
    const secondClient = await sessionFor(secondOwner.id, "ownerpin2");

    const [resA, resB] = await Promise.all([
      owner.request(`/api/people/${secondOwner.id}`, { method: "PATCH", body: { role: "admin" } }),
      secondClient.request(`/api/people/${ownerId}`, { method: "PATCH", body: { role: "admin" } }),
    ]);
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBe(400);

    const roster = (await (await owner.get("/api/people")).json()) as Array<{ role: string }>;
    expect(roster.filter((p) => p.role === "owner").length).toBeGreaterThanOrEqual(1);
  });

  test("a deleted person cannot sign in again", async () => {
    const owner = await ownerSession();
    const child = await addPerson(owner, "Bramble", "child");
    await owner.request(`/api/people/${child.id}`, { method: "DELETE" });

    const profiles = (await (await new TestClient().get("/api/auth/profiles")).json()) as Array<{ id: string }>;
    expect(profiles.some((p) => p.id === child.id)).toBe(false);
  });
});

// The erasure itself. These are the tests that make "deleted" mean
// deleted rather than "hidden from one list".
describe("deleting a person erases what the household held about them", () => {
  test("their memories, conversations, settings and jobs are really gone", async () => {
    const owner = await ownerSession();
    const person = await addPerson(owner, "Bramble", "teen", "theirpin1");
    const client = await sessionFor(person.id, "theirpin1");

    // Real data through the real paths, not rows poked into tables.
    remember(toPersonRow(person.id), {
      text: "Bramble likes trains",
      category: "preference",
      tier: "durable",
      scope: "person",
      person: person.id,
      source: "hub",
      importance: 0.5,
    });
    const conversationResult = resolveOrCreateConversation(toPersonRow(person.id), "chat");
    if (!conversationResult.ok) throw new Error(conversationResult.error);
    logTurn(toPersonRow(person.id), "chat", "hello", {
      reply: { text: "hi" },
      source: "model",
      safety: {
        flagged: false,
        categories: [],
        action: "allow",
        notify_parent: false,
        matched_signals: [],
        checked_at: new Date().toISOString(),
      },
      conversation_id: conversationResult.value.id,
      turn_id: "turn-testfixture",
    });
    setValue(toPersonRow(person.id), `person:${person.id}`, "tts.voice_id", "alba");
    setValue(toPersonRow(person.id), `person:${person.id}`, MAIL_VIPS_KEY, '{"vips":["vip@example.com"]}');
    await openLocalRuleStore(person.id, "person-mail-account").createRule({ id: "r1", name: "R", when: { from: "x" }, then: { label: "news" } });
    scheduleJob(toPersonRow(person.id), "joke", "tell", "every:1d", {});
    expect((await client.get("/api/auth/me")).status).toBe(200);

    const res = await owner.request(`/api/people/${person.id}`, { method: "DELETE" });
    const { erased } = (await res.json()) as { erased: Record<string, number> };
    expect(erased.memories).toBeGreaterThan(0);
    // SHELL-SEARCH-03: exactly 1, not just > 0 - the one turn logged
    // above, read via a pre-delete SELECT COUNT(*) now (a review: the
    // old `.changes`-from-the-DELETE read was silently inflated by
    // conversation_turns_fts's own sync trigger, and a > 0 assertion
    // would have passed identically whether that fix was present,
    // absent, or later regressed).
    expect(erased.conversations).toBe(1);
    expect(erased.conversationThreads).toBeGreaterThan(0);
    expect(erased.settings).toBeGreaterThan(0);
    expect(erased.scheduledJobs).toBeGreaterThan(0);

    // memory_records is the one deliberate exception (step 10, session-a-
    // intelligence.md): the row is kept as a tombstone, not deleted - a
    // hard delete cannot be told apart from "never existed" once a robot
    // or a second hub syncs. Its own content is gone, checked directly.
    expect(countRows("memory_records", "person", person.id)).toBeGreaterThan(0);
    const tombstone = sqlite.query("SELECT * FROM memory_records WHERE person = ?").get(person.id) as {
      status: string;
      text: string;
      embedding_space: string | null;
      deleted_at: string | null;
    };
    expect(tombstone.status).toBe("archived");
    expect(tombstone.text).toBe("[forgotten]");
    expect(tombstone.embedding_space).toBeNull();
    expect(tombstone.deleted_at).not.toBeNull();

    expect(countRows("conversation_turns", "person_id", person.id)).toBe(0);
    expect(countRows("conversations", "person_id", person.id)).toBe(0);
    expect(countRows("settings_values", "scope", `person:${person.id}`)).toBe(0);
    expect(countRows("scheduled_jobs", "person_id", person.id)).toBe(0);
    expect(countRows("person_credentials", "person_id", person.id)).toBe(0);
    expect(countRows("episodes", "person_id", person.id)).toBe(0); // episodes deleted with turns
    expect(db.select().from(mailLocalRules).all().filter((row) => row.personId === person.id)).toEqual([]);
    expect(sqlite.query("SELECT COUNT(*) AS n FROM settings_values WHERE scope = ? AND key = ?").get(`person:${person.id}`, MAIL_VIPS_KEY)).toMatchObject({ n: 0 });
  });

  // getmaipai/home#214: an artifact on one of their turns, or a job tied to
  // one of their conversations, held a foreign key the turn and
  // conversation deletes broke, so the whole removal rolled back and the
  // person stayed in the household.
  test("someone with an artifact in a chat and a job tied to a conversation can be removed, and both go with them", async () => {
    const owner = await ownerSession();
    const person = await addPerson(owner, "Pippa", "teen", "theirpin1");
    const conversation = resolveOrCreateConversation(toPersonRow(person.id), "chat");
    if (!conversation.ok) throw new Error(conversation.error);
    logTurn(toPersonRow(person.id), "chat", "write me a packing list", {
      reply: { text: "Here is your packing list." },
      source: "model",
      safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() },
      conversation_id: conversation.value.id,
      turn_id: "turn-artifact214",
    });
    createArtifact({ conversationId: conversation.value.id, turnId: "turn-artifact214", kind: "markdown", title: "Packing list", body: "Socks", createdBy: person.id, provenance: "{}" });
    createJob({ id: "job-214", kind: "image", startedBy: person.id, forPerson: person.id, title: "A picture", state: "running", conversationId: conversation.value.id, provenance: { producer: "test" } });
    createJob({ id: "job-household-214", kind: "model_download", startedBy: "system", forPerson: null, title: "A model", state: "running", provenance: { producer: "test" } });

    const res = await owner.request(`/api/people/${person.id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    const roster = (await (await owner.get("/api/people")).json()) as Array<{ id: string }>;
    expect(roster.some((p) => p.id === person.id)).toBe(false);
    expect(countRows("conversation_turns", "person_id", person.id)).toBe(0);
    expect(countRows("artifacts", "conversation_id", conversation.value.id)).toBe(0);
    expect(countRows("jobs", "conversation_id", conversation.value.id)).toBe(0);
    // A household job tied to no conversation is not theirs to take.
    expect(countRows("jobs", "id", "job-household-214")).toBe(1);
  });

  // Their session dies with them: a deleted person holding a live cookie
  // would keep making requests as somebody the household removed.
  test("their signed-in session stops working immediately", async () => {
    const owner = await ownerSession();
    const person = await addPerson(owner, "Bramble", "teen", "theirpin1");
    const client = await sessionFor(person.id, "theirpin1");
    expect((await client.get("/api/auth/me")).status).toBe(200);

    await owner.request(`/api/people/${person.id}`, { method: "DELETE" });
    expect((await client.get("/api/auth/me")).status).toBe(401);
  });

  // The tombstone, and why it is kept: a row that simply vanishes is
  // indistinguishable to a robot syncing later from one it has not been
  // told about yet, so the delete would undo itself on the next sync.
  // What is kept is the fact of the person, not their details.
  test("the tombstone keeps who it was but not their nickname or birthdate", async () => {
    const owner = await ownerSession();
    const person = await addPerson(owner, "Bramble", "child");
    await owner.request(`/api/people/${person.id}`, {
      method: "PATCH",
      body: { nickname: "Bee", birthdate: "2015-04-02" },
    });

    await owner.request(`/api/people/${person.id}`, { method: "DELETE" });

    const row = sqlite.query("SELECT * FROM people WHERE id = ?").get(person.id) as {
      display_name: string;
      nickname: string | null;
      birthdate: string | null;
      deleted_at: string | null;
    };
    expect(row.deleted_at).not.toBeNull();
    expect(row.display_name).toBe("Bramble");
    expect(row.nickname).toBeNull();
    expect(row.birthdate).toBeNull();
  });

  // The test that keeps this honest as the schema grows: every table
  // holding a column that points at a person has to be handled by
  // erasePersonData, or a delete quietly stops being a delete.
  test("no table is left holding rows about a deleted person", async () => {
    const owner = await ownerSession();
    const person = await addPerson(owner, "Bramble", "teen", "theirpin1");
    const personClient = await sessionFor(person.id, "theirpin1");
    remember(toPersonRow(person.id), {
      text: "Bramble likes trains",
      category: "preference",
      tier: "durable",
      scope: "person",
      person: person.id,
      source: "hub",
      importance: 0.5,
    });
    resolveOrCreateConversation(toPersonRow(person.id), "chat");
    setValue(toPersonRow(person.id), `person:${person.id}`, "tts.voice_id", "alba");
    setValue(toPersonRow(person.id), `person:${person.id}`, MAIL_VIPS_KEY, '{"vips":["vip@example.com"]}');
    await openLocalRuleStore(person.id, "person-mail-account").createRule({ id: "r1", name: "R", when: { from: "x" }, then: { label: "news" } });
    // PROJECTS-01a: a project (chat folder) with a chat in it.
    const folderRes = await personClient.post("/api/chat-folders", { name: "Trains" });
    expect(folderRes.status).toBe(201);
    const folderId = ((await folderRes.json()) as { id: string }).id;
    expect((await personClient.post("/api/conversations", { folder_id: folderId })).status).toBe(201);

    // Step 7: a code review (2026-09-06) found entities/relationships/
    // grants/approvals entirely unexercised by this test - it never
    // created a row in any of them, so the per-column loop below passed
    // trivially even before erasePersonData() was fixed to actually
    // clear them.
    const ownEntity = (await (await personClient.post("/api/entities", { kind: "person", name: "Bramble's pen pal", scope: "person" })).json()) as { id: string };
    const otherEntity = (await (await owner.post("/api/entities", { kind: "pet", name: "Bruno" })).json()) as { id: string };
    // requireRoleOrGrant(["owner","admin"], "relationships.manage") gates
    // writes - a teen has neither, so this is the owner stating it on
    // Bramble's behalf (explicit `person`), not Bramble's own client.
    const relRes = await owner.post("/api/relationships", { type: "owns", from_id: ownEntity.id, to_id: otherEntity.id, scope: "person", person: person.id });
    expect(relRes.status).toBe(201);
    const grantRes = await owner.post("/api/grants", { person: person.id, action: "backups.run", effect: "allow" });
    expect(grantRes.status).toBe(201);
    const approvalRes = await personClient.post("/api/approvals", { kind: "browse_url", details: {} });
    expect(approvalRes.status).toBe(201);

    // Issue #37: passkeys, paired devices, device tokens and the TOTP
    // secret were entirely unexercised by this test too - the same
    // trivial-pass gap the comment above already calls out for
    // entities/relationships/grants/approvals, just never closed for
    // these four tables. No HTTP route exercises WebAuthn registration or
    // TOTP setup in tests, so these are inserted directly, the same way
    // personLifecycle.test.ts's own memorializePerson() tests already do.
    const now = new Date().toISOString();
    db.insert(passkeyCredentials)
      .values({ id: "cred-erasure-test", personId: person.id, publicKey: "x", counter: 0, transports: "[]", deviceType: "singleDevice", backedUp: false, name: "Bramble's iPhone", createdAt: now })
      .run();
    db.insert(devices)
      .values({ id: "device-erasure-test", kind: "phone", name: "Bramble's iPhone", personId: person.id, createdAt: now, updatedAt: now, hlc: now })
      .run();
    db.insert(deviceTokens)
      .values({ id: "token-erasure-test", deviceId: "device-erasure-test", personId: person.id, tokenHash: "hash", expiresAt: now, createdAt: now })
      .run();
    db.insert(totpSecrets).values({ personId: person.id, secretEncrypted: "enc", enabled: true, createdAt: now, updatedAt: now }).run();

    // FACE-01: biometric_prints was entirely unexercised by this test
    // too, the same trivial-pass gap the comments above call out for
    // every other table added since this test was written.
    const ownerRow = sqlite.query("SELECT id FROM people WHERE role = 'owner'").get() as { id: string };
    db.insert(biometricPrints)
      .values({
        id: newBiometricPrintId(),
        personId: person.id,
        modality: "face",
        modelId: "sface-r100",
        modelSha256: "a".repeat(64),
        dim: 128,
        embeddingEncrypted: "enc-embedding",
        consentAt: now,
        consentedByPersonId: ownerRow.id,
        createdAt: now,
        updatedAt: now,
        hlc: now,
      })
      .run();

    await owner.request(`/api/people/${person.id}`, { method: "DELETE" });

    const tables = sqlite
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    for (const { name } of tables) {
      // `people` and `memory_records` both hold a tombstone on purpose
      // (step 10, session-a-intelligence.md, for the latter): a row that
      // simply vanishes is indistinguishable to a robot syncing later
      // from one it was never told about, so a hard delete would undo
      // itself on the next sync. What's checked instead, right below, is
      // that the tombstoned row's own CONTENT is actually gone.
      // `biometric_prints` is the same shape (FACE-01's own design: the
      // print's metadata is evidence a real consent happened and
      // outlives the person; only the embedding itself is scrubbed).
      if (name === "people" || name === "memory_records" || name === "biometric_prints" || name.startsWith("__drizzle")) continue;
      const columns = sqlite.query(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>;
      for (const col of columns) {
        const isPersonColumn = col.name === "person_id" || col.name === "person" || col.name === "creator_id";
        const isScopeColumn = col.name === "scope";
        if (!isPersonColumn && !isScopeColumn) continue;
        const needle = isScopeColumn ? `person:${person.id}` : person.id;
        const left = (
          sqlite.query(`SELECT COUNT(*) AS n FROM ${name} WHERE ${col.name} = ?`).get(needle) as { n: number }
        ).n;
        expect(left, `${name}.${col.name} still holds rows for a deleted person`).toBe(0);
      }
    }

    const tombstone = sqlite.query("SELECT text, embedding_space, deleted_at FROM memory_records WHERE person = ?").get(person.id) as {
      text: string;
      embedding_space: string | null;
      deleted_at: string | null;
    };
    expect(tombstone.text).toBe("[forgotten]");
    expect(tombstone.embedding_space).toBeNull();
    expect(tombstone.deleted_at).not.toBeNull();

    const printTombstone = sqlite.query("SELECT embedding_encrypted, deleted_at, consented_by_person_id FROM biometric_prints WHERE person_id = ?").get(person.id) as {
      embedding_encrypted: string | null;
      deleted_at: string | null;
      consented_by_person_id: string;
    };
    expect(printTombstone.embedding_encrypted).toBeNull();
    expect(printTombstone.deleted_at).not.toBeNull();
    expect(printTombstone.consented_by_person_id).toBe(ownerRow.id);
  });

  test("erases projects and person-owned operational rows but keeps household lists", async () => {
    const owner = await ownerClient();
    const person = await addPerson(owner, "Project owner", "teen");
    const now = new Date().toISOString();
    const projectId = "project-erasure-209-210";
    db.insert(projects).values({ id: projectId, person: person.id, type: "research", title: "Notes", state: "done", plan: "{}", steps: "[]", artifacts: "[]", provenance: "{}", hlc: now, createdAt: now, updatedAt: now }).run();
    const projectPath = join(projectsDir, projectId);
    mkdirSync(projectPath, { recursive: true });
    writeFileSync(join(projectPath, "result.txt"), "private project output");
    db.insert(lists).values({ id: "list-person-erasure", scope: "person", person: person.id, kind: "todo", title: "Personal", items: "[]", source: "hub", createdAt: now, updatedAt: now, hlc: now }).run();
    db.insert(lists).values({ id: "list-household-erasure", scope: "household", person: person.id, kind: "shopping", title: "Shared", items: "[]", source: "hub", createdAt: now, updatedAt: now, hlc: now }).run();
    db.insert(commands).values({ id: "command-erasure", creatorId: person.id, trigger: "private phrase", minRole: "teen", actionKind: "reply", actionData: "{}", createdAt: now }).run();
    db.insert(notificationDeliveries).values({ id: "delivery-erasure", typeId: "test", recipientId: person.id, text: "private", channels: "[]", createdAt: now }).run();
    db.insert(notificationHolds).values({ id: "hold-erasure", typeId: "test", recipientId: person.id, text: "private", options: "[]", deliverAfter: now }).run();
    db.insert(replyConstraints).values({ id: "constraint-erasure", conversationId: "none", person: person.id, kind: "tone", value: "quiet", setAt: now, hlc: now }).run();
    db.insert(musicJobs).values({ id: "music-erasure", personId: person.id, task: "generate", request: JSON.stringify({ prompt: "private request" }), state: "queued", createdAt: now, updatedAt: now, hlc: now }).run();
    db.insert(codingTokenUsage).values({ personId: person.id, day: "2026-10-31", tokens: 123, updatedAt: now }).run();
    const memoryId = "memory-pending-erasure";
    db.insert(memoryRecords).values({ id: memoryId, recordKind: "memory", text: "private memory", category: "fact", tier: "durable", status: "active", scope: "person", person: person.id, source: "hub", importance: 0.5, createdAt: now, lastUsedAt: now, hlc: now }).run();
    db.insert(pendingMemoryWork).values({ memoryId, reason: "embed_failed", queuedAt: now }).run();
    db.insert(devices).values({ id: "device-command-erasure", kind: "phone", name: "Phone", personId: person.id, createdAt: now, updatedAt: now, hlc: now }).run();
    db.insert(deviceCommands).values({ id: "device-command-row-erasure", deviceId: "device-command-erasure", kind: "notify", payload: "{}", issuedAt: now }).run();

    const result = await owner.request(`/api/people/${person.id}`, { method: "DELETE" });
    expect(result.status).toBe(200);
    for (const [table, column, value] of [
      ["projects", "id", projectId], ["lists", "id", "list-person-erasure"], ["commands", "id", "command-erasure"],
      ["notification_deliveries", "id", "delivery-erasure"], ["notification_holds", "id", "hold-erasure"],
      ["reply_constraints", "id", "constraint-erasure"], ["music_jobs", "id", "music-erasure"],
      ["coding_token_usage", "person_id", person.id],
      ["pending_memory_work", "memory_id", memoryId], ["device_commands", "id", "device-command-row-erasure"],
    ] as const) expect(countRows(table, column, value)).toBe(0);
    expect(existsSync(projectPath)).toBe(false);
    expect(countRows("lists", "id", "list-household-erasure")).toBe(1);
  });
});

// The cached-role case auth.ts's invalidateSessionCacheForPerson was
// written for, and which nothing called until now: a session caches the
// whole PersonRow, so a demotion that does not evict it leaves the
// demoted person acting with their old role until the cache expires.
describe("a role change takes effect immediately", () => {
  test("a demoted admin loses admin access on their very next request", async () => {
    const owner = await ownerSession();
    const admin = await addPerson(owner, "Marlow", "admin", "adminpin1");
    const adminClient = await sessionFor(admin.id, "adminpin1");
    expect((await adminClient.get("/api/backups")).status).toBe(200);

    await owner.request(`/api/people/${admin.id}`, { method: "PATCH", body: { role: "adult" } });

    expect((await adminClient.get("/api/backups")).status).toBe(403);
  });

  test("a birthdate edit leaves the role band unchanged on the next request", async () => {
    const owner = await ownerSession();
    const adultLabeled = await addPerson(owner, "Rover", "adult", "roverpin1");
    const client = await sessionFor(adultLabeled.id, "roverpin1");

    const asAdult = await client.post("/api/safety/check", { text: "This is our secret, don't tell your parents" });
    expect((await asAdult.json() as Record<string, unknown>).flagged).toBe(false); // grooming never fires against an adult speaker

    const fifteenYearsAgo = new Date();
    fifteenYearsAgo.setFullYear(fifteenYearsAgo.getFullYear() - 15);
    await owner.request(`/api/people/${adultLabeled.id}`, {
      method: "PATCH",
      body: { birthdate: fifteenYearsAgo.toISOString().slice(0, 10) },
    });

    const asTeen = await client.post("/api/safety/check", { text: "This is our secret, don't tell your parents" });
    const body = (await asTeen.json()) as Record<string, unknown>;
    expect(body.flagged).toBe(false);
    expect(body.notify_parent).not.toBe(true);
  });
});

// Batch delete (docs/UI.md > Batch actions, added 2026-09-05 at Jesse's
// request: every list of things a household can delete offers a
// multi-select).
describe("POST /api/people/batch-delete", () => {
  test("deletes everyone selected, and erases each one's data", async () => {
    const owner = await ownerSession();
    const a = await addPerson(owner, "Bramble", "child");
    const b = await addPerson(owner, "Clover", "teen");
    remember(toPersonRow(a.id), {
      text: "Bramble likes trains",
      category: "preference",
      tier: "durable",
      scope: "person",
      person: a.id,
      source: "hub",
      importance: 0.5,
    });

    const res = await owner.post("/api/people/batch-delete", { ids: [a.id, b.id] });
    expect(res.status).toBe(200);
    const { outcomes } = (await res.json()) as { outcomes: Array<{ id: string; deleted: boolean }> };
    expect(outcomes.every((o) => o.deleted)).toBe(true);

    const roster = (await (await owner.get("/api/people")).json()) as Array<{ id: string }>;
    expect(roster.some((p) => p.id === a.id || p.id === b.id)).toBe(false);
    // Tombstoned, not deleted (step 10) - see the dedicated test above
    // for the full tombstone-content assertions.
    expect(countRows("memory_records", "person", a.id)).toBe(1);
  });

  // Partial success: one refusal must not take the whole batch down with
  // it, or a family selecting five people and hitting one protected
  // profile gets nothing done and no idea why.
  test("deletes what it can and says why it left the rest alone", async () => {
    const owner = await ownerSession();
    const child = await addPerson(owner, "Bramble", "child");
    const ownerId = ((await (await owner.get("/api/auth/me")).json()) as { id: string }).id;

    const res = await owner.post("/api/people/batch-delete", { ids: [child.id, ownerId] });
    const { outcomes } = (await res.json()) as {
      outcomes: Array<{ id: string; deleted: boolean; reason?: string }>;
    };
    expect(outcomes.find((o) => o.id === child.id)?.deleted).toBe(true);
    const refused = outcomes.find((o) => o.id === ownerId);
    expect(refused?.deleted).toBe(false);
    expect(refused?.reason).toMatch(/your own profile/);
  });

  test("every person in a batch is held to the same rules as a single delete", async () => {
    const owner = await ownerSession();
    const admin = await addPerson(owner, "Marlow", "admin", "adminpin1");
    const admin2 = await addPerson(owner, "Nadia", "admin", "adminpin2");
    const child = await addPerson(owner, "Bramble", "child");
    const adminClient = await sessionFor(admin.id, "adminpin1");

    const res = await adminClient.post("/api/people/batch-delete", { ids: [child.id, admin2.id] });
    const { outcomes } = (await res.json()) as {
      outcomes: Array<{ id: string; deleted: boolean; reason?: string }>;
    };
    expect(outcomes.find((o) => o.id === child.id)?.deleted).toBe(true);
    // An admin may not delete a peer here either.
    expect(outcomes.find((o) => o.id === admin2.id)?.deleted).toBe(false);
  });

  test("refuses a request that selected nobody, or that is not a list of ids", async () => {
    const owner = await ownerSession();
    expect((await owner.post("/api/people/batch-delete", { ids: [] })).status).toBe(400);
    expect((await owner.post("/api/people/batch-delete", { ids: "everyone" })).status).toBe(400);
    expect((await owner.post("/api/people/batch-delete", {})).status).toBe(400);
  });

  test("a child cannot batch-delete anyone", async () => {
    const owner = await ownerSession();
    const child = await addPerson(owner, "Bramble", "child");
    const other = await addPerson(owner, "Clover", "teen");
    const childClient = await sessionFor(child.id);

    expect((await childClient.post("/api/people/batch-delete", { ids: [other.id] })).status).toBe(403);
  });
});

// Step 7: enabled, guest expiry, memorialise.
describe("enabled and guest expiry", () => {
  test("an admin can disable a profile, and re-enable it", async () => {
    const owner = await ownerSession();
    const adult = await addPerson(owner, "Marlow", "adult", "theirpin1");

    const disableRes = await owner.request(`/api/people/${adult.id}`, { method: "PATCH", body: { enabled: false } });
    expect(disableRes.status).toBe(200);
    expect(((await disableRes.json()) as { enabled: boolean }).enabled).toBe(false);

    const enableRes = await owner.request(`/api/people/${adult.id}`, { method: "PATCH", body: { enabled: true } });
    expect(((await enableRes.json()) as { enabled: boolean }).enabled).toBe(true);
  });

  test("a disabled person cannot sign in even with the right PIN", async () => {
    const owner = await ownerSession();
    const adult = await addPerson(owner, "Marlow", "adult", "theirpin1");
    await owner.request(`/api/people/${adult.id}`, { method: "PATCH", body: { enabled: false } });

    const client = new TestClient();
    const res = await client.post("/api/auth/verify-secret", { personId: adult.id, secret: "theirpin1" });
    // Same "Profile not found" a deleted person gets, not a wrong-secret
    // 401 - a disabled profile shouldn't leak that the secret was right.
    expect(res.status).toBe(404);
  });

  test("refuses to disable your own profile", async () => {
    const owner = await ownerSession();
    const ownerId = ((await (await owner.get("/api/auth/me")).json()) as { id: string }).id;
    const res = await owner.request(`/api/people/${ownerId}`, { method: "PATCH", body: { enabled: false } });
    expect(res.status).toBe(403);
  });

  test("guest_expires_at is only settable on a guest profile", async () => {
    const owner = await ownerSession();
    const created = await owner.post("/api/people", {
      displayName: "Bramble",
      role: "adult",
      guestExpiresAt: "2026-12-31T00:00:00.000Z",
    });
    expect(created.status).toBe(400);
  });

  test("a guest set to expire in the past cannot sign in", async () => {
    const owner = await ownerSession();
    const past = new Date(Date.now() - 1000).toISOString();
    const created = await owner.post("/api/people", { displayName: "Guest", role: "guest", controls: "teen", guestExpiresAt: past });
    expect(created.status).toBe(201);
    const guest = (await created.json()) as { id: string };

    const { disableExpiredGuests } = await import("@/lib/personLifecycle");
    disableExpiredGuests();

    const client = new TestClient();
    const res = await client.post("/api/auth/select", { personId: guest.id });
    expect(res.status).toBe(404); // disabled (by disableExpiredGuests()) - same "Profile not found" a deleted person gets
  });
});

describe("POST /api/people/:id/memorialize", () => {
  test("revokes the target's credentials and marks them memorialised", async () => {
    const owner = await ownerSession();
    const adult = await addPerson(owner, "Marlow", "adult", "theirpin1");

    const res = await owner.request(`/api/people/${adult.id}/memorialize`, { method: "POST" });
    expect(res.status).toBe(200);

    const client = new TestClient();
    const signInRes = await client.post("/api/auth/verify-secret", { personId: adult.id, secret: "theirpin1" });
    expect(signInRes.status).toBe(400); // "No PIN or password set" - the credential is gone
  });

  test("requires owner/admin", async () => {
    const owner = await ownerSession();
    const adult1 = await addPerson(owner, "Marlow", "adult", "pin11111");
    const adult2 = await addPerson(owner, "Nadia", "adult", "pin22222");
    const adult1Client = await sessionFor(adult1.id, "pin11111");

    const res = await adult1Client.request(`/api/people/${adult2.id}/memorialize`, { method: "POST" });
    expect(res.status).toBe(403);
  });

  test("refuses to memorialize your own profile", async () => {
    const owner = await ownerSession();
    const ownerId = ((await (await owner.get("/api/auth/me")).json()) as { id: string }).id;
    const res = await owner.request(`/api/people/${ownerId}/memorialize`, { method: "POST" });
    expect(res.status).toBe(403);
  });
});

describe("people writes that cannot half-apply (AUDIT-ROUTES-01)", () => {
  test("POST /api/people leaves no person row when hashing the secret throws", async () => {
    const { spyOn } = await import("bun:test");
    const secretModule = await import("@/lib/secret");
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const before = (sqlite.query("SELECT COUNT(*) AS n FROM people").get() as { n: number }).n;
    const spy = spyOn(secretModule, "hashSecret").mockRejectedValue(new Error("hash exploded"));
    try {
      const res = await client.post("/api/people", { displayName: "Bramble", role: "adult", secret: "1234" });
      expect(res.status).toBe(500);
    } finally { spy.mockRestore(); }
    expect((sqlite.query("SELECT COUNT(*) AS n FROM people").get() as { n: number }).n).toBe(before);
    expect(sqlite.query("SELECT 1 FROM people WHERE display_name = 'Bramble'").get()).toBeNull();
  });

  test("PATCH refuses a bad session-lock value before the profile changes", async () => {
    const client = new TestClient();
    const setup = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const { person } = (await setup.json()) as { person: { id: string } };
    const res = await client.request(`/api/people/${person.id}`, { method: "PATCH", body: { displayName: "Renamed", sessionLockTimeoutMinutes: 5000 } });
    expect(res.status).toBe(400);
    expect((sqlite.query("SELECT display_name AS n FROM people WHERE id = ?").get(person.id) as { n: string }).n).toBe("Sage");
  });
});
