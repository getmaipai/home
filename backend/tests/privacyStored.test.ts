import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { entities, people } from "@/db/schema";
import { enrollVoiceSample } from "@/lib/biometricPrints";
import { rememberThing } from "@/lib/perception/thingMemory";
import { recordPlateVisit } from "@/lib/perception/plateMemory";
import { addPersonalWatch } from "@/lib/personalWatches";
import { nextHlc } from "@/lib/hlc";
import { setHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());

type Store = { id: string; label: string; why: string; items: string[] };
const EVERY = ["face_prints", "voice_prints", "cloned_voices", "unnamed_faces", "performer_faces", "places", "things", "plates", "camera_alerts", "mail_calendar_watches", "price_watches"];

test("the list names every biometric and place store, and only an admin sees the household's (plan P46)", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const marlow = (await (await owner.post("/api/people", { displayName: "Marlow", role: "adult", secret: "adultpin1" })).json()) as { id: string };
  const marlowRow = db.select().from(people).where(eq(people.id, marlow.id)).get()! as PersonRow;
  expect(enrollVoiceSample(sage, sage.id, Array.from({ length: 192 }, () => 0.1)).ok).toBe(true);
  const now = new Date().toISOString();
  db.insert(entities).values({ id: "entity-kitchen", kind: "place", placeKind: "area", name: "Kitchen", source: "local", createdAt: now, updatedAt: now, hlc: nextHlc() } as never).run();
  setHouseholdSettingValue("perception.thing_memory", true);
  expect(rememberThing({ companion: null, kind: "car", brand: "Acme", model: "Wagon", source: "test", at: now, fingerprint: { model_id: "m", model_sha256: "a".repeat(64), dim: 2, embedding: [1, 0] } })).not.toBeNull();
  recordPlateVisit("TEST123", "source-front-door", "event-1");
  addPersonalWatch(sage.id, { source: "mail", from: "the school", about: "Friday" });

  const res = await owner.request("/api/privacy/stored");
  expect(res.status).toBe(200);
  const stores = ((await res.json()) as { stores: Store[] }).stores;
  expect(stores.map((s) => s.id)).toEqual(EVERY);
  expect(stores.every((s) => s.label.length > 0 && s.why.length > 0)).toBe(true);
  const items = (id: string) => stores.find((s) => s.id === id)!.items;
  expect(items("voice_prints")).toEqual(["Sage"]);
  expect(items("places")).toEqual(["Kitchen"]);
  expect(items("things")).toHaveLength(1);
  expect(items("plates")).toEqual(["A plate with no label"]);
  expect(items("mail_calendar_watches")).toEqual(["Friday"]);
  expect(JSON.stringify(stores)).not.toContain("TEST123");

  const other = new TestClient();
  await other.post("/api/auth/verify-secret", { personId: marlowRow.id, secret: "adultpin1" });
  const mine = (await (await other.request("/api/privacy/stored")).json()) as { stores: Store[] };
  expect(mine.stores.map((s) => s.id)).toEqual(["face_prints", "voice_prints", "cloned_voices", "mail_calendar_watches", "price_watches"]);
  expect(mine.stores.flatMap((s) => s.items)).toEqual([]);
});
