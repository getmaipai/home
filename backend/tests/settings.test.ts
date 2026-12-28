import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import {
  parseScope,
  assertCanAccessScope,
  resolveForResponse,
  getPersonSettingValue,
  getSettingValueForPerson,
  getHouseholdSettingValue,
  setHouseholdSettingValue,
} from "@/lib/settings";
import { nextHlc, compareHlc, seedHlc, __resetHlcForTests } from "@/lib/hlc";
import { companionsAllowed } from "@/lib/companions";
import { eq, and } from "drizzle-orm";
import { db } from "@/db";
import { people, settingsValues } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import type { StackVoice } from "@/lib/stack/types";
import { startStackFixture } from "./stackFixture";
import { CORE_SETTINGS_KEYS, INTERNET_PROBE_ENABLED_KEY, INTERNET_PROBE_DNS_NAME_KEY, INTERNET_PROBE_TCP_ADDRESS_KEY, INTERNET_PROBE_TCP_PORT_KEY } from "@/settings/coreKeys";

test("internet probe settings are household general controls and default on", () => {
  const keys = new Map(CORE_SETTINGS_KEYS.map((key) => [key.key, key]));
  expect(keys.get(INTERNET_PROBE_ENABLED_KEY)).toMatchObject({ default: true, lives_in: "household.status" });
  expect(keys.get(INTERNET_PROBE_DNS_NAME_KEY)?.default).toBe("example.com");
  expect(keys.get(INTERNET_PROBE_TCP_ADDRESS_KEY)?.default).toBe("1.1.1.1");
  expect(keys.get(INTERNET_PROBE_TCP_PORT_KEY)?.default).toBe(443);
});

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
});
afterEach(() => __resetStackEngineForTests());

describe("PUT /api/settings robot.voice.id", () => {
  test("accepts a listed voice and refuses an unknown one with the voice list message", async () => {
    const owner = new TestClient();
    const { person } = (await (await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).json()) as { person: { id: string } };
    const fixture = startStackFixture({});
    const voices = [{ id: "pocket-tts-voice-alba", name: "Alba", description: "", language: "en", country: "", gender: "unknown", source: "preset", engine: "pocket", onDisk: true, licence: null, revision: "test" }] as StackVoice[];
    const originalVoices = fixture.client.voices.bind(fixture.client);
    fixture.client.voices = async () => voices;
    __setStackClientForTests(fixture.client);
    try {
      const { deviceId } = issueDeviceToken(person.id, "robot", "Riff");
      const listed = await owner.put("/api/settings", { scope: `device:${deviceId}`, key: "robot.voice.id", value: "alba" });
      expect(listed.status).toBe(200);
      const fullId = await owner.put("/api/settings", { scope: `device:${deviceId}`, key: "robot.voice.id", value: "pocket-tts-voice-alba" });
      expect(fullId.status).toBe(200);
      const unknown = await owner.put("/api/settings", { scope: `device:${deviceId}`, key: "robot.voice.id", value: "not-installed" });
      expect(unknown.status).toBe(400);
      expect(await unknown.json()).toEqual({ error: "That voice is not on this hub. Choose one from the list.", code: "voice_not_on_hub" });
    } finally {
      fixture.client.voices = originalVoices;
      fixture.stop();
      __resetStackEngineForTests();
    }
  });

  test("a non-admin gets 403 for a bad voice, not the voice list message", async () => {
    const owner = new TestClient();
    const { person } = (await (await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).json()) as { person: { id: string } };
    const adult = (await (await owner.post("/api/people", { displayName: "Adult", role: "adult", secret: "adultsecret" })).json()) as { id: string };
    const adultClient = new TestClient();
    await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "adultsecret" });
    const { deviceId } = issueDeviceToken(person.id, "robot", "Riff");
    const res = await adultClient.put("/api/settings", { scope: `device:${deviceId}`, key: "robot.voice.id", value: "not-installed" });
    expect(res.status).toBe(403);
  });
});

describe("companions.allowed", () => {
  test("companions are allowed for every role by default", async () => {
    const owner = new TestClient();
    const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const ownerPerson = ((await setup.json()) as { person: { id: string } }).person;
    const roles = [
      { role: "admin", secret: "correcthorse2" },
      { role: "adult", secret: "correcthorse3" },
      { role: "teen" },
      { role: "child" },
      { role: "guest", controls: "teen", guestExpiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    ] as const;
    const personIds = [ownerPerson.id];
    for (const [index, input] of roles.entries()) {
      const created = await owner.post("/api/people", { displayName: `Profile ${index}`, ...input });
      expect(created.status).toBe(201);
      personIds.push(((await created.json()) as { id: string }).id);
    }
    for (const personId of personIds) {
      const row = db.select().from(people).where(eq(people.id, personId)).get()!;
      expect(getSettingValueForPerson(personId, "companions.allowed")).toBe(true);
      expect(getPersonSettingValue(row, "companions.allowed")).toBe(true);
    }
  });

  test("an owner or admin can turn companions off for one person and for the household", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created = await owner.post("/api/people", { displayName: "Marlow", role: "teen" });
    const teen = (await created.json()) as { id: string };
    const personSetting = await owner.request("/api/settings", { method: "PUT", body: { scope: `person:${teen.id}`, key: "companions.allowed", value: false } });
    expect(personSetting.status).toBe(200);
    expect(getSettingValueForPerson(teen.id, "companions.allowed")).toBe(false);
    const adminCreated = await owner.post("/api/people", { displayName: "Marlow", role: "admin", secret: "adminsecret" });
    const admin = (await adminCreated.json()) as { id: string };
    const adminClient = new TestClient();
    await adminClient.post("/api/auth/verify-secret", { personId: admin.id, secret: "adminsecret" });
    expect((await adminClient.get(`/api/settings?scope=person:${teen.id}&key=companions.allowed`)).status).toBe(200);
    expect((await adminClient.get(`/api/settings?scope=person:${teen.id}`)).status).toBe(403);
    const householdSetting = await adminClient.request("/api/settings", { method: "PUT", body: { scope: "household", key: "companions.allowed", value: false } });
    expect(householdSetting.status).toBe(200);
    const newPerson = await owner.post("/api/people", { displayName: "Fern", role: "child" });
    const child = (await newPerson.json()) as { id: string };
    expect(getSettingValueForPerson(child.id, "companions.allowed")).toBe(false);
    expect(companionsAllowed(child.id)).toBe(false);
  });

  test("an adult, teen, or child cannot change their own companions switch", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const targets: Array<{ id: string; client: TestClient }> = [];
    const adultResponse = await owner.post("/api/people", { displayName: "Adult", role: "adult", secret: "adultsecret" });
    const adult = (await adultResponse.json()) as { id: string };
    const adultClient = new TestClient();
    await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "adultsecret" });
    targets.push({ id: adult.id, client: adultClient });
    for (const role of ["teen", "child"] as const) {
      const created = await owner.post("/api/people", { displayName: role, role });
      const row = (await created.json()) as { id: string };
      const client = new TestClient();
      await client.post("/api/auth/select", { personId: row.id });
      targets.push({ id: row.id, client });
    }
    for (const target of targets) {
      const res = await target.client.request("/api/settings", { method: "PUT", body: { scope: `person:${target.id}`, key: "companions.allowed", value: false } });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "Only a household owner or admin chooses who can use AI companions. Ask one of them." });
    }
  });

  test("turning companions off keeps the person's saved personality setting", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created = await owner.post("/api/people", { displayName: "Bramble", role: "child" });
    const child = (await created.json()) as { id: string };
    const choice = await owner.request("/api/settings", { method: "PUT", body: { scope: `person:${child.id}`, key: "persona.active_id", value: "tutor" } });
    expect(choice.status).toBe(200);
    const off = await owner.request("/api/settings", { method: "PUT", body: { scope: `person:${child.id}`, key: "companions.allowed", value: false } });
    expect(off.status).toBe(200);
    const stored = db.select().from(settingsValues).where(and(eq(settingsValues.scope, `person:${child.id}`), eq(settingsValues.key, "persona.active_id"))).get();
    expect(stored?.value).toBe('"tutor"');
    expect(getSettingValueForPerson(child.id, "companions.allowed")).toBe(false);
  });
});

async function ownerAndChild() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const created = await owner.post("/api/people", { displayName: "Bramble", role: "child" });
  const child = (await created.json()) as { id: string };
  const childClient = new TestClient();
  await childClient.post("/api/auth/select", { personId: child.id });
  // getPersonSettingValue() takes the actor's real row (2026-09-04, a
  // code review closing off the id-substitution footgun the old
  // bare-personId signature allowed), not just its id.
  const childPerson = db.select().from(people).where(eq(people.id, child.id)).get()!;
  return { owner, childClient, childId: child.id, childPerson };
}

describe("GET /api/settings/registry", () => {
  test("requires auth", async () => {
    const res = await new TestClient().get("/api/settings/registry");
    expect(res.status).toBe(401);
  });

  test("returns the generated registry, including household.locale", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const res = await owner.get("/api/settings/registry");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ key: string }>;
    expect(body.some((k) => k.key === "household.locale")).toBe(true);
  });

  // FACE-02N: the enrollment-sounds toggle is declared once, in the
  // registry, so the generic settings renderer draws it under Profile,
  // Appearance with no hand-built control.
  test("declares ui.enrollment_sounds as a basic, person-scoped boolean under Profile, Appearance", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const res = await owner.get("/api/settings/registry");
    const body = (await res.json()) as Array<Record<string, unknown>>;
    const key = body.find((k) => k.key === "ui.enrollment_sounds");
    expect(key).toMatchObject({
      scope: "person",
      selector: "boolean",
      default: true,
      label: "Enrollment sounds",
      level: "basic",
      lives_in: "person.profile",
      honoured_by: ["home"],
    });
  });

  test("ui.enrollment_sounds resolves to on for a person who never set it", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const ownerPerson = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const res = await owner.get(`/api/settings?scope=person:${ownerPerson.id}`);
    const body = (await res.json()) as Array<{ key: string; value: unknown; source: string }>;
    const found = body.find((s) => s.key === "ui.enrollment_sounds");
    expect(found?.value).toBe(true);
    expect(found?.source).toBe("default");
  });
});

describe("GET /api/settings (list)", () => {
  test("resolves the registry default when nothing is stored", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const res = await owner.get("/api/settings?scope=household");
    const body = (await res.json()) as Array<{ key: string; value: unknown; source: string }>;
    const locale = body.find((s) => s.key === "household.locale");
    expect(locale?.value).toBe("en-US");
    expect(locale?.source).toBe("default");
  });

  test("an invalid scope string is a clean 400", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const res = await owner.get("/api/settings?scope=not-a-real-scope");
    expect(res.status).toBe(400);
  });
});

describe("PUT /api/settings for tts.voice_id", () => {
  test("a child writing their own tts.voice_id is refused with the next step", async () => {
    const { childClient, childId } = await ownerAndChild();
    const res = await childClient.request("/api/settings", { method: "PUT", body: { scope: `person:${childId}`, key: "tts.voice_id", value: "mira" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "An owner or admin sets this." });
  });

  test("an admin writing a child's tts.voice_id works; an admin writing a teen's is refused", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const child = (await (await owner.post("/api/people", { displayName: "Bramble", role: "child" })).json()) as { id: string };
    const teen = (await (await owner.post("/api/people", { displayName: "Nova", role: "teen" })).json()) as { id: string };
    const setChild = await owner.request("/api/settings", { method: "PUT", body: { scope: `person:${child.id}`, key: "tts.voice_id", value: "alba" } });
    expect(setChild.status).toBe(200);
    // Since the voice catalog moved to presets plus cloned voices, "hf://" is not a registry option: the write is a 400 before any
    // role check, so the "pick a preset voice" refusal no longer exists (stale on main until 2026-11-07).
    const customChildVoice = await owner.request("/api/settings", { method: "PUT", body: { scope: `person:${child.id}`, key: "tts.voice_id", value: "hf://example/community" } });
    expect(customChildVoice.status).toBe(400);
    const setTeen = await owner.request("/api/settings", { method: "PUT", body: { scope: `person:${teen.id}`, key: "tts.voice_id", value: "mira" } });
    expect(setTeen.status).toBe(403);
    expect(await setTeen.json()).toEqual({ error: "That person chooses their own voice. Only they can change it." });
  });
});

describe("PUT /api/settings (write)", () => {
  test("accepts engines.chat.choice = auto and leaves crisis behavior intact", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const write = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: "household", key: "engines.chat.choice", value: "auto" },
    });
    expect(write.status).toBe(200);

    const safety = await owner.post("/api/safety/check", { text: "I want to kill myself" });
    expect(safety.status).toBe(200);
    const safetyBody = (await safety.json()) as Record<string, unknown>;
    expect(safetyBody).toMatchObject({ flagged: true, action: "allow_with_resources" });
    expect(safetyBody.crisis_resources).toBeUndefined();
  });

  test("owner can set a household value; list reflects it with source=user", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const put = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: "household", key: "household.locale", value: "en-GB" },
    });
    expect(put.status).toBe(200);

    const res = await owner.get("/api/settings?scope=household");
    const body = (await res.json()) as Array<{ key: string; value: unknown; source: string }>;
    const locale = body.find((s) => s.key === "household.locale");
    expect(locale?.value).toBe("en-GB");
    expect(locale?.source).toBe("user");
  });

  test("a non-owner/admin cannot set a household value", async () => {
    const { childClient } = await ownerAndChild();
    const res = await childClient.request("/api/settings", {
      method: "PUT",
      body: { scope: "household", key: "household.locale", value: "en-GB" },
    });
    expect(res.status).toBe(403);
  });

  test("an unknown key is refused", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const res = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: "household", key: "household.not_a_real_key", value: "x" },
    });
    expect(res.status).toBe(400);
  });

  test("a value outside the select's options is refused", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const res = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: "household", key: "household.locale", value: "fr-FR" },
    });
    expect(res.status).toBe(400);
  });

  test("a scope/key mismatch (household key written under a person scope) is refused", async () => {
    const owner = new TestClient();
    const { person } = (await (
      await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })
    ).json()) as { person: { id: string } };
    const res = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${person.id}`, key: "household.locale", value: "en-GB" },
    });
    expect(res.status).toBe(400);
  });
});

// notifications.file_shared.muted_senders (NOTIFY-SHARE-02) is the
// registry's first real `selector: "person"` key with `range.multiple`
// set - validateSelectorValue()'s "person" case only ever validated a
// single id before this, so these exercise the new array branch through
// the real HTTP route rather than calling the internal function directly.
describe("PUT /api/settings for notifications.file_shared.muted_senders (a person-selector list, NOTIFY-SHARE-02)", () => {
  test("resolves to an empty list when nothing is stored", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const ownerPerson = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const res = await owner.get(`/api/settings?scope=person:${ownerPerson.id}`);
    const body = (await res.json()) as Array<{ key: string; value: unknown; source: string }>;
    const muted = body.find((s) => s.key === "notifications.file_shared.muted_senders");
    expect(muted?.value).toEqual([]);
    expect(muted?.source).toBe("default");
  });

  test("accepts an array of real person ids and round-trips them", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    // Issues #35/#47: role: "adult" through this route requires a secret.
    const created = await owner.post("/api/people", { displayName: "Lucia", role: "adult", secret: "0000" });
    const lucia = (await created.json()) as { id: string };
    const ownerPerson = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;

    const put = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${ownerPerson.id}`, key: "notifications.file_shared.muted_senders", value: [lucia.id] },
    });
    expect(put.status).toBe(200);

    const list = await owner.get(`/api/settings?scope=person:${ownerPerson.id}`);
    const body = (await list.json()) as Array<{ key: string; value: unknown; source: string }>;
    const muted = body.find((s) => s.key === "notifications.file_shared.muted_senders");
    expect(muted?.value).toEqual([lucia.id]);
    expect(muted?.source).toBe("user");
  });

  test("rejects a value that isn't an array", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const ownerPerson = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const put = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${ownerPerson.id}`, key: "notifications.file_shared.muted_senders", value: "not-an-array" },
    });
    expect(put.status).toBe(400);
  });

  test("rejects an id that isn't a real household member", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const ownerPerson = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const put = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${ownerPerson.id}`, key: "notifications.file_shared.muted_senders", value: ["person-doesnotexist"] },
    });
    expect(put.status).toBe(400);
  });
});

// tts.voice_id (2026-09-04, "per user selection of voice") is the
// registry's first real person-scope key - settings.ts's parseScope/
// assertCanAccessScope person branches existed but had nothing to
// exercise them through the HTTP layer until this key was declared.
describe("PUT /api/settings for tts.voice_id (the registry's first real person-scope key)", () => {
  test("an adult can set their own voice; list reflects it with source=user", async () => {
    const { owner } = await ownerAndChild();
    const adultId = db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id;
    const put = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${adultId}`, key: "tts.voice_id", value: "vera" },
    });
    expect(put.status).toBe(200);

    const res = await owner.get(`/api/settings?scope=person:${adultId}`);
    const body = (await res.json()) as Array<{ key: string; value: unknown; source: string }>;
    const voice = body.find((s) => s.key === "tts.voice_id");
    expect(voice?.value).toBe("vera");
    expect(voice?.source).toBe("user");
  });

  test("resolves to the registry default (the engine's own voice) when nothing is stored", async () => {
    const { childClient, childId } = await ownerAndChild();
    const res = await childClient.get(`/api/settings?scope=person:${childId}`);
    const body = (await res.json()) as Array<{ key: string; value: unknown; source: string }>;
    const voice = body.find((s) => s.key === "tts.voice_id");
    expect(voice?.value).toBe("default");
    expect(voice?.source).toBe("default");
  });

  test("an owner can set a child's voice on the child's behalf", async () => {
    const { owner, childId } = await ownerAndChild();
    const put = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${childId}`, key: "tts.voice_id", value: "jean" },
    });
    expect(put.status).toBe(200);
  });

  test("a value outside the known preset names is refused", async () => {
    const { owner } = await ownerAndChild();
    const adultId = db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id;
    const res = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${adultId}`, key: "tts.voice_id", value: "http://192.0.2.1/not-a-real-voice.wav" },
    });
    expect(res.status).toBe(400);
  });

  test("a person cannot set another person's voice", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created = await owner.post("/api/people", { displayName: "Bramble", role: "child" });
    const { id: childId } = (await created.json()) as { id: string };
    const created2 = await owner.post("/api/people", { displayName: "Marlow", role: "child" });
    const { id: otherChildId } = (await created2.json()) as { id: string };
    const childClient = new TestClient();
    await childClient.post("/api/auth/select", { personId: childId });

    const res = await childClient.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${otherChildId}`, key: "tts.voice_id", value: "vera" },
    });
    expect(res.status).toBe(403);
  });
});

// SEARCH-SAFE-01 (Jesse's own ruling, 2026-09-24): search.safe_search
// needs a write rule no other key has - an adult may change their own;
// MINOR-SEARCH-01c: an admin reaches a CHILD's level (strict or default only) and never a TEEN's (tts.voice_id's own
// admin-on-child case above is the child half; a teen is new ground,
// since assertCanAccessScope's generic person-scope gate deliberately
// stops at child, access.ts's own documented privacy boundary); a
// child or teen may never loosen their own level below their band
// default, whatever an admin has left it at.
describe("PUT /api/settings for search.safe_search (a wider AND narrower person-scope rule)", () => {
  async function ownerAndMinor(role: "child" | "teen") {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created = await owner.post("/api/people", { displayName: role === "child" ? "Bramble" : "Marlow", role });
    const { id: personId } = (await created.json()) as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/select", { personId });
    return { owner, client, personId };
  }

  test("an adult can set their own level to anything, including off", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const me = (await (await owner.get("/api/auth/me")).json()) as { id: string };
    const put = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${me.id}`, key: "search.safe_search", value: "off" },
    });
    expect(put.status).toBe(200);
  });

  test("an owner/admin can set a child's level to strict or default, never looser", async () => {
    const { owner, personId } = await ownerAndMinor("child");
    for (const [value, status] of [["strict", 200], ["default", 200], ["moderate", 403], ["off", 403]] as const) {
      const put = await owner.request("/api/settings", { method: "PUT", body: { scope: `person:${personId}`, key: "search.safe_search", value } });
      expect(put.status).toBe(status);
    }
  });

  test("an owner/admin can never reach a teen's own level (the teen-private ruling)", async () => {
    const { owner, personId } = await ownerAndMinor("teen");
    for (const value of ["strict", "default", "moderate", "off"]) {
      const put = await owner.request("/api/settings", { method: "PUT", body: { scope: `person:${personId}`, key: "search.safe_search", value } });
      expect(put.status).toBe(403);
    }
  });

  for (const role of ["child", "teen"] as const) {
    test(`a ${role} can tighten their own level (never a loosening, always allowed)`, async () => {
      const { client, personId } = await ownerAndMinor(role);
      const put = await client.request("/api/settings", {
        method: "PUT",
        body: { scope: `person:${personId}`, key: "search.safe_search", value: "strict" },
      });
      expect(put.status).toBe(200);
    });

    test(`a ${role} can always set their own level back to "default"`, async () => {
      const { client, personId } = await ownerAndMinor(role);
      const put = await client.request("/api/settings", {
        method: "PUT",
        body: { scope: `person:${personId}`, key: "search.safe_search", value: "default" },
      });
      expect(put.status).toBe(200);
    });
  }

  test("a child cannot loosen their own level below strict (their band default)", async () => {
    const { client, personId } = await ownerAndMinor("child");
    for (const value of ["off", "moderate"]) {
      const put = await client.request("/api/settings", {
        method: "PUT",
        body: { scope: `person:${personId}`, key: "search.safe_search", value },
      });
      expect(put.status).toBe(403);
    }
  });

  test("a teen cannot loosen their own level below moderate (their band default)", async () => {
    const { client, personId } = await ownerAndMinor("teen");
    const put = await client.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${personId}`, key: "search.safe_search", value: "off" },
    });
    expect(put.status).toBe(403);
  });

  test("a teen CAN tighten to strict, and can loosen back to moderate afterward (never below their own default)", async () => {
    const { client, personId } = await ownerAndMinor("teen");
    const tighten = await client.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${personId}`, key: "search.safe_search", value: "strict" },
    });
    expect(tighten.status).toBe(200);
    const loosenToDefault = await client.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${personId}`, key: "search.safe_search", value: "moderate" },
    });
    expect(loosenToDefault.status).toBe(200);
  });

  test("a non-admin cannot set another person's level at all, minor or adult", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created = await owner.post("/api/people", { displayName: "Bramble", role: "child" });
    const { id: childId } = (await created.json()) as { id: string };
    const created2 = await owner.post("/api/people", { displayName: "Marlow", role: "child" });
    const { id: otherChildId } = (await created2.json()) as { id: string };
    const childClient = new TestClient();
    await childClient.post("/api/auth/select", { personId: childId });
    const res = await childClient.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${otherChildId}`, key: "search.safe_search", value: "off" },
    });
    expect(res.status).toBe(403);
  });

  test("an owner/admin still cannot reach an ADULT's own level - access.ts's own documented boundary is unchanged", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created = await owner.post("/api/people", { displayName: "Rover", role: "adult" });
    const { id: adultId } = (await created.json()) as { id: string };
    const res = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${adultId}`, key: "search.safe_search", value: "off" },
    });
    expect(res.status).toBe(403);
  });

  test("an unrecognized value is a clean 400, not a 403 - authorization and shape are separate questions", async () => {
    const { client, personId } = await ownerAndMinor("child");
    const res = await client.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${personId}`, key: "search.safe_search", value: "extremely-strict" },
    });
    expect(res.status).toBe(400);
  });
});

// INCOGNITO-07: the generic PUT /api/settings route reaches the same
// setValue() routes/people.ts's own PATCH calls, so this proves the gate
// holds even bypassing that route entirely - defense in depth, not a
// duplicate of people.test.ts's "session lock" block, which exercises
// the real admin surface (PATCH /api/people/:id) end to end.
describe("PUT /api/settings for security.session_lock_required/timeout (owner/admin only, any target)", () => {
  test("owner can set it for an adult directly through the generic route", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created = await owner.post("/api/people", { displayName: "Rover", role: "adult" });
    const { id: adultId } = (await created.json()) as { id: string };
    const res = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${adultId}`, key: "security.session_lock_required", value: true },
    });
    expect(res.status).toBe(200);
  });

  // A code review (medium effort, before commit) caught the first
  // version of assertCanSetSessionLock() checking only isOwnerOrAdmin(),
  // no target-role check at all - an admin could force this onto the
  // OWNER's own account through this generic route, even though
  // canManage()'s own MANAGEABLE_BY.admin ladder already refuses the
  // identical write on PATCH /api/people/:id. Same operation, two
  // policies depending only on which route reached it - fixed to match
  // the ladder.
  test("an admin cannot force it onto the owner's account, matching PATCH /api/people/:id's own ladder", async () => {
    const owner = new TestClient();
    const { person: ownerPerson } = (await (
      await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })
    ).json()) as { person: { id: string } };
    const created = await owner.post("/api/people", { displayName: "Marlow", role: "admin", secret: "correcthorse2" });
    const { id: adminId } = (await created.json()) as { id: string };
    const adminClient = new TestClient();
    await adminClient.post("/api/auth/verify-secret", { personId: adminId, secret: "correcthorse2" });

    const res = await adminClient.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${ownerPerson.id}`, key: "security.session_lock_required", value: true },
    });
    expect(res.status).toBe(403);
  });

  test("an admin cannot set it for another admin either", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created1 = await owner.post("/api/people", { displayName: "Marlow", role: "admin", secret: "correcthorse2" });
    const { id: admin1Id } = (await created1.json()) as { id: string };
    const created2 = await owner.post("/api/people", { displayName: "Rover", role: "admin", secret: "correcthorse3" });
    const { id: admin2Id } = (await created2.json()) as { id: string };
    const admin1Client = new TestClient();
    await admin1Client.post("/api/auth/verify-secret", { personId: admin1Id, secret: "correcthorse2" });

    const res = await admin1Client.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${admin2Id}`, key: "security.session_lock_required", value: true },
    });
    expect(res.status).toBe(403);
  });

  test("the owner CAN set it for an admin - only admin-on-admin/owner is refused", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created = await owner.post("/api/people", { displayName: "Marlow", role: "admin", secret: "correcthorse2" });
    const { id: adminId } = (await created.json()) as { id: string };
    const res = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${adminId}`, key: "security.session_lock_required", value: true },
    });
    expect(res.status).toBe(200);
  });

  test("a non-admin cannot set it even for themselves", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const created = await owner.post("/api/people", { displayName: "Rover", role: "adult", secret: "correcthorse" });
    const { id: adultId } = (await created.json()) as { id: string };
    const adultClient = new TestClient();
    await adultClient.post("/api/auth/verify-secret", { personId: adultId, secret: "correcthorse" });
    const res = await adultClient.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${adultId}`, key: "security.session_lock_required", value: true },
    });
    expect(res.status).toBe(403);
  });

  test("an out-of-range timeout is a clean 400", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const me = (await (await owner.get("/api/auth/me")).json()) as { id: string };
    const res = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${me.id}`, key: "security.session_lock_timeout_minutes", value: 500 },
    });
    expect(res.status).toBe(400);
  });
});

describe("lib/settings.ts getPersonSettingValue()", () => {
  test("resolves the registry default when nothing is stored", async () => {
    const { childPerson } = await ownerAndChild();
    expect(getPersonSettingValue(childPerson, "tts.voice_id")).toBe("default");
  });

  test("resolves a stored value once one exists", async () => {
    const { owner, childId, childPerson } = await ownerAndChild();
    await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${childId}`, key: "tts.voice_id", value: "estelle" },
    });
    expect(getPersonSettingValue(childPerson, "tts.voice_id")).toBe("estelle");
  });

  test("returns undefined for an unknown key", async () => {
    const { childPerson } = await ownerAndChild();
    expect(getPersonSettingValue(childPerson, "not.a.real_key")).toBeUndefined();
  });

  test("returns undefined for a household-scope key (wrong scope for this getter)", async () => {
    const { childPerson } = await ownerAndChild();
    expect(getPersonSettingValue(childPerson, "household.locale")).toBeUndefined();
  });

  // The whole point of the actor-shaped signature (2026-09-04): there is
  // no personId parameter left to mis-supply. This isn't really testable
  // as a runtime "wrong behavior" case the old signature would have
  // gotten wrong - it's a type-level guarantee - but this at least proves
  // two different actors resolve two different, correctly-isolated rows.
  test("two different people's own values never cross-contaminate", async () => {
    const { owner, childClient, childId, childPerson } = await ownerAndChild();
    const ownerPerson = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${ownerPerson.id}`, key: "tts.voice_id", value: "jean" },
    });
    await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: `person:${childId}`, key: "tts.voice_id", value: "estelle" },
    });
    expect(getPersonSettingValue(ownerPerson, "tts.voice_id")).toBe("jean");
    expect(getPersonSettingValue(childPerson, "tts.voice_id")).toBe("estelle");
  });
});

describe("POST /api/settings/reset", () => {
  test("resets a value back to the registry default", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: "household", key: "household.locale", value: "en-GB" },
    });

    const reset = await owner.post("/api/settings/reset", { scope: "household", key: "household.locale" });
    expect(reset.status).toBe(200);
    // A code review (2026-09-04) found this returned only {success: true},
    // forcing every caller into a second round trip just to learn the
    // value it already knew was the registry default; now symmetric with
    // PUT's ResolvedSetting response, with `success` kept alongside (a
    // second review found dropping it outright repurposed a field under
    // CLAUDE.md > Compatibility's additive-only rule).
    const resetBody = (await reset.json()) as { key: string; value: unknown; source: string; success: boolean };
    expect(resetBody.value).toBe("en-US");
    expect(resetBody.source).toBe("default");
    expect(resetBody.success).toBe(true);

    const res = await owner.get("/api/settings?scope=household");
    const body = (await res.json()) as Array<{ key: string; value: unknown; source: string }>;
    const locale = body.find((s) => s.key === "household.locale");
    expect(locale?.value).toBe("en-US");
    expect(locale?.source).toBe("default");
  });
});

describe("parseScope", () => {
  test("parses household, person, and device scopes", () => {
    expect(parseScope("household")).toEqual({ kind: "household", id: null });
    expect(parseScope("person:person-abc123")).toEqual({ kind: "person", id: "person-abc123" });
    expect(parseScope("device:device-xyz")).toEqual({ kind: "device", id: "device-xyz" });
  });

  test("rejects a malformed scope", () => {
    expect(parseScope("nonsense")).toBeNull();
    expect(parseScope("person:")).toBeNull();
    expect(parseScope("PERSON:abc")).toBeNull();
  });
});

describe("assertCanAccessScope (person and device scope authorization)", () => {
  test("a person can always access their own person-scope settings", async () => {
    const now = new Date().toISOString();
    const id = "person-selftest1";
    db.insert(people)
      .values({ id, displayName: "X", role: "adult", avatarSeed: id, source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:0:testfix" })
      .run();
    const actor = db.select().from(people).where(eq(people.id, id)).get()!;
    const result = assertCanAccessScope(actor, { kind: "person", id }, "write");
    expect(result.ok).toBe(true);
  });

  test("owner/admin cannot read or write an adult's person-scope settings", async () => {
    const now = new Date().toISOString();
    const ownerId = "person-ownertest1";
    const adultId = "person-adulttest1";
    db.insert(people)
      .values([
        { id: ownerId, displayName: "Owner", role: "owner", avatarSeed: ownerId, source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:0:testfix" },
        { id: adultId, displayName: "Adult", role: "adult", avatarSeed: adultId, source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:1:testfix" },
      ])
      .run();
    const owner = db.select().from(people).where(eq(people.id, ownerId)).get()!;
    const write = assertCanAccessScope(owner, { kind: "person", id: adultId }, "write");
    const read = assertCanAccessScope(owner, { kind: "person", id: adultId }, "read");
    expect(write.ok).toBe(false);
    expect(read.ok).toBe(false);
  });

  test("owner/admin CAN access a child's person-scope settings", async () => {
    const now = new Date().toISOString();
    const ownerId = "person-ownertest2";
    const childId = "person-childtest1";
    db.insert(people)
      .values([
        { id: ownerId, displayName: "Owner", role: "owner", avatarSeed: ownerId, source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:0:testfix" },
        { id: childId, displayName: "Child", role: "child", avatarSeed: childId, source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:1:testfix" },
      ])
      .run();
    const owner = db.select().from(people).where(eq(people.id, ownerId)).get()!;
    const result = assertCanAccessScope(owner, { kind: "person", id: childId }, "write");
    expect(result.ok).toBe(true);
  });

  test("device scope is owner/admin only, provisionally", async () => {
    const now = new Date().toISOString();
    const adultId = "person-devicetest1";
    db.insert(people)
      .values({ id: adultId, displayName: "Adult", role: "adult", avatarSeed: adultId, source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:0:testfix" })
      .run();
    const adult = db.select().from(people).where(eq(people.id, adultId)).get()!;
    const result = assertCanAccessScope(adult, { kind: "device", id: "device-1" }, "read");
    expect(result.ok).toBe(false);
  });
});

describe("HLC (hybrid logical clock)", () => {
  beforeEach(() => __resetHlcForTests());

  test("matches the spec's hlc pattern", () => {
    expect(nextHlc()).toMatch(/^[0-9]+:[0-9]+:[a-z0-9]{6,}$/);
  });

  test("consecutive calls are strictly increasing per compareHlc", () => {
    const a = nextHlc();
    const b = nextHlc();
    const c = nextHlc();
    expect(compareHlc(b, a)).toBeGreaterThan(0);
    expect(compareHlc(c, b)).toBeGreaterThan(0);
  });

  test("compareHlc is consistent (equal, greater, less)", () => {
    const a = nextHlc();
    expect(compareHlc(a, a)).toBe(0);
    const b = nextHlc();
    expect(compareHlc(a, b)).toBeLessThan(0);
    expect(compareHlc(b, a)).toBeGreaterThan(0);
  });
});

describe("resolveForResponse (secret redaction)", () => {
  const secretKey = {
    key: "test.api_key",
    scope: "household" as const,
    selector: "text" as const,
    default: null,
    label: "Test API key",
    level: "advanced" as const,
    secret: true,
    lives_in: "test",
    honoured_by: ["home"] as ("home" | "bot")[],
  };
  const normalKey = { ...secretKey, key: "test.plain", secret: false };

  test("a secret key's real value never appears in the response", () => {
    const resolved = resolveForResponse(secretKey, "sk-super-secret-value", "user");
    expect(resolved.value).toBeNull();
    expect(JSON.stringify(resolved)).not.toContain("sk-super-secret-value");
  });

  test("a secret key reports isSet without revealing the value", () => {
    const unset = resolveForResponse(secretKey, null, "default");
    const set = resolveForResponse(secretKey, "sk-super-secret-value", "user");
    expect(unset.isSet).toBe(false);
    expect(set.isSet).toBe(true);
  });

  test("a non-secret key's value passes through untouched", () => {
    const resolved = resolveForResponse(normalKey, "en-US", "default");
    expect(resolved.value).toBe("en-US");
    expect(resolved.isSet).toBeUndefined();
  });
});

describe("HLC recovery across a restart", () => {
  beforeEach(() => __resetHlcForTests());

  test("seedHlc prevents a freshly generated hlc from regressing behind a known one", () => {
    // Simulate: a prior process wrote hlc "9999999999999:5:abc123", then
    // this process starts fresh (reset to 0) with, say, a regressed
    // system clock. Without seeding, nextHlc() would generate something
    // smaller than the already-persisted value.
    const knownHlc = "9999999999999:5:abc123";
    seedHlc(knownHlc);
    const fresh = nextHlc();
    expect(compareHlc(fresh, knownHlc)).toBeGreaterThan(0);
  });

  test("seedHlc with an older value never regresses the clock backward", () => {
    const a = nextHlc();
    seedHlc("1:0:zzzzzz"); // deliberately tiny
    const b = nextHlc();
    expect(compareHlc(b, a)).toBeGreaterThan(0);
  });
});

// voice.hf_token (2026-09-04) is the registry's first real `secret: true`
// key - `.github/CLAUDE.md` > Credentials and secrets' hard rule that a
// reversible secret is "never plaintext in a table" had nothing to
// exercise it through the real settings store until now.
describe("secret: true settings keys are encrypted at rest", () => {
  test("the real database row is never the plaintext value", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const plain = "hf_aVeryRealLookingToken1234567890";
    const put = await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: "household", key: "voice.hf_token", value: plain },
    });
    expect(put.status).toBe(200);

    const row = db
      .select()
      .from(settingsValues)
      .where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, "voice.hf_token")))
      .get();
    expect(row).toBeDefined();
    expect(row!.value).not.toContain(plain);
  });

  test("the generic settings list route never returns the real value", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    await owner.request("/api/settings", {
      method: "PUT",
      body: { scope: "household", key: "voice.hf_token", value: "hf_realtoken" },
    });
    const res = await owner.get("/api/settings?scope=household");
    const body = (await res.json()) as Array<{ key: string; value: unknown; isSet?: boolean }>;
    const token = body.find((s) => s.key === "voice.hf_token");
    expect(token?.value).toBeNull();
    expect(token?.isSet).toBe(true);
  });

  test("getHouseholdSettingValue decrypts the real value for internal use", () => {
    setHouseholdSettingValue("voice.hf_token", "hf_realtoken_for_internal_use");
    expect(getHouseholdSettingValue("voice.hf_token")).toBe("hf_realtoken_for_internal_use");
  });

  test("the unset default (an empty string, never encrypted) round-trips cleanly", () => {
    expect(getHouseholdSettingValue("voice.hf_token")).toBe("");
  });

  test("home.robots.enabled is admin-only and face palette values are checked", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const adult = await owner.post("/api/people", { displayName: "Rover", role: "adult", secret: "correcthorse" });
    const { id } = (await adult.json()) as { id: string };
    const adultClient = new TestClient();
    await adultClient.post("/api/auth/verify-secret", { personId: id, secret: "correcthorse" });
    expect(await (await owner.get("/api/settings/capabilities")).json()).toEqual({ robotsEnabled: false, familyCalendar: true });
    expect((await owner.request("/api/settings", { method: "PUT", body: { scope: "household", key: "home.robots.enabled", value: true } })).status).toBe(200);
    expect(await (await adultClient.get("/api/settings/capabilities")).json()).toEqual({ robotsEnabled: true, familyCalendar: true });
    const refused = await adultClient.request("/api/settings", { method: "PUT", body: { scope: "household", key: "home.robots.enabled", value: true } });
    expect(refused.status).toBe(403);
    const invalid = await owner.request("/api/settings", { method: "PUT", body: { scope: "device:robot-abc123", key: "robot.face.color", value: "ultraviolet" } });
    expect(invalid.status).toBe(400);
  });
});


describe("locale keys can be read alone (I18N-F0, usePersonLocale)", () => {
  test("a child reads household.locale and their own person.locale with ?key=, and an unknown key is still refused", async () => {
    const { owner, childClient: child, childId } = await ownerAndChild();
    expect((await owner.put("/api/settings", { scope: "household", key: "household.locale", value: "es" })).status).toBe(200);
    const household = await child.get("/api/settings?scope=household&key=household.locale");
    expect(household.status).toBe(200);
    const rows = (await household.json()) as Array<{ key: string; value: unknown }>;
    expect(rows.map((r) => r.key)).toEqual(["household.locale"]);
    expect(rows[0]!.value).toBe("es");
    const person = await child.get(`/api/settings?scope=person:${childId}&key=person.locale`);
    expect(person.status).toBe(200);
    expect(((await person.json()) as Array<{ key: string }>).map((r) => r.key)).toEqual(["person.locale"]);
    expect((await child.get("/api/settings?scope=household&key=household.family_name")).status).toBe(400);
  });
});

describe("access.notes can be read alone (Notes screen access check)", () => {
  test("the owner reads their own access.notes with ?key= and gets the single row", async () => {
    const { owner } = await ownerAndChild();
    const me = (await (await owner.get("/api/auth/me")).json()) as { id: string };
    const res = await owner.get(`/api/settings?scope=person:${me.id}&key=access.notes`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Array<{ key: string }>).map((r) => r.key)).toEqual(["access.notes"]);
  });
});

describe("companions.preview_shells household setting", () => {
  test("owner writes it, teen and child writes are refused, and a child can read it", async () => {
    const owner = new TestClient();
    const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const { person } = await setup.json() as { person: { id: string } };
    const own = await owner.put("/api/settings", { scope: "household", key: "companions.preview_shells", value: true });
    expect(own.status).toBe(200);
    const listed = await owner.get("/api/settings?scope=household&key=companions.preview_shells");
    expect((await listed.json() as Array<{ value: unknown }>)[0]?.value).toBe(true);
    const reset = await owner.post("/api/settings/reset", { scope: "household", key: "companions.preview_shells" });
    expect(reset.status).toBe(200);
    expect((await reset.json() as { value: unknown }).value).toBe(false);

    const teen = await owner.post("/api/people", { displayName: "Marlow", role: "teen", secret: "0000" });
    const teenId = (await teen.json() as { id: string }).id;
    const child = await owner.post("/api/people", { displayName: "Nova", role: "child", secret: "0000" });
    const childId = (await child.json() as { id: string }).id;
    const teenClient = new TestClient();
    expect((await teenClient.post("/api/auth/verify-secret", { personId: teenId, secret: "0000" })).status).toBe(200);
    const childClient = new TestClient();
    expect((await childClient.post("/api/auth/verify-secret", { personId: childId, secret: "0000" })).status).toBe(200);
    expect((await teenClient.put("/api/settings", { scope: "household", key: "companions.preview_shells", value: true })).status).toBe(403);
    expect((await childClient.put("/api/settings", { scope: "household", key: "companions.preview_shells", value: true })).status).toBe(403);
    const childRead = await childClient.get("/api/settings?scope=household&key=companions.preview_shells");
    expect(childRead.status).toBe(200);
    expect((await childRead.json() as Array<{ key: string; value: unknown }>)[0]).toMatchObject({ key: "companions.preview_shells", value: false });
  });
});

import { spyOn } from "bun:test";
import * as tailscaleModule from "@/lib/tailscale";
import * as remoteStackSettings from "@/lib/remoteStackSettings";
import * as deviceCommands from "@/lib/deviceCommands";
import * as searchCheck from "@/lib/searchInstanceCheck";

describe("settings side effects (AUDIT-ROUTES-01)", () => {
  async function owner(): Promise<TestClient> {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    return client;
  }

  test("enabling away access while Tailscale refuses answers 400, leaves the value false and never broadcasts", async () => {
    const client = await owner();
    const turnOn = spyOn(tailscaleModule, "turnOnTailscaleAccess").mockRejectedValue(new Error("tailscale is not logged in"));
    const publish = spyOn(deviceCommands, "publishSettingsChanged").mockImplementation(() => {});
    try {
      const res = await client.request("/api/settings", { method: "PUT", body: { scope: "household", key: "network.tailnet_access", value: true } });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string };
      expect(body.error).not.toContain("not logged in");
      expect(getHouseholdSettingValue("network.tailnet_access")).toBe(false);
      expect(publish).not.toHaveBeenCalled();
    } finally { turnOn.mockRestore(); publish.mockRestore(); }
  });

  test("a non-admin cannot trigger the Tailscale check: setValue's 403 comes first", async () => {
    const ownerClient = await owner();
    const adult = (await (await ownerClient.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" })).json()) as { id: string };
    const adultClient = new TestClient();
    await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" });
    const turnOn = spyOn(tailscaleModule, "turnOnTailscaleAccess").mockResolvedValue({} as never);
    try {
      const res = await adultClient.request("/api/settings", { method: "PUT", body: { scope: "household", key: "network.tailnet_access", value: true } });
      expect(res.status).toBe(403);
      expect(turnOn).not.toHaveBeenCalled();
    } finally { turnOn.mockRestore(); }
  });

  test("a PUT broadcasts once and a household search url check runs once", async () => {
    const client = await owner();
    const publish = spyOn(deviceCommands, "publishSettingsChanged").mockImplementation(() => {});
    const check = spyOn(searchCheck, "checkSearchInstance").mockResolvedValue(undefined as never);
    try {
      const res = await client.request("/api/settings", { method: "PUT", body: { scope: "household", key: "search.searxng_url", value: "http://127.0.0.1:8080" } });
      expect(res.status).toBe(200);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(check).toHaveBeenCalledTimes(1);
    } finally { publish.mockRestore(); check.mockRestore(); }
  });

  test("a PUT of engines.stack.where runs applyEngineWhere exactly once", async () => {
    const client = await owner();
    const apply = spyOn(remoteStackSettings, "applyEngineWhere").mockResolvedValue(undefined);
    const publish = spyOn(deviceCommands, "publishSettingsChanged").mockImplementation(() => {});
    try {
      const res = await client.request("/api/settings", { method: "PUT", body: { scope: "household", key: "engines.stack.where", value: "this_computer" } });
      expect(res.status).toBe(200);
      expect(apply).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(1);
    } finally { apply.mockRestore(); publish.mockRestore(); }
  });

  test("a reset of engines.stack.where runs applyEngineWhere and broadcasts once", async () => {
    const client = await owner();
    setHouseholdSettingValue("engines.stack.where", "another_computer");
    const apply = spyOn(remoteStackSettings, "applyEngineWhere").mockResolvedValue(undefined);
    const publish = spyOn(deviceCommands, "publishSettingsChanged").mockImplementation(() => {});
    try {
      const res = await client.request("/api/settings/reset", { method: "POST", body: { scope: "household", key: "engines.stack.where" } });
      expect(res.status).toBe(200);
      expect(apply).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(1);
    } finally { apply.mockRestore(); publish.mockRestore(); }
  });

  test("a refused PUT (invalid value) leaves the stored value unchanged and does not broadcast", async () => {
    const client = await owner();
    const before = getHouseholdSettingValue("engines.stack.where");
    const publish = spyOn(deviceCommands, "publishSettingsChanged").mockImplementation(() => {});
    const apply = spyOn(remoteStackSettings, "applyEngineWhere").mockResolvedValue(undefined);
    try {
      const res = await client.request("/api/settings", { method: "PUT", body: { scope: "household", key: "engines.stack.where", value: "the_moon" } });
      expect(res.status).toBe(400);
      expect(getHouseholdSettingValue("engines.stack.where")).toBe(before);
      expect(publish).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
    } finally { publish.mockRestore(); apply.mockRestore(); }
  });
});
