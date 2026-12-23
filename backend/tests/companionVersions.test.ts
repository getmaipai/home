import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { companionsRoutes } from "@/routes/companions";
import { createHouseholdCompanion, getHouseholdCompanion, householdCompanionFolder, listCompanionPersonalityVersions, saveHouseholdCompanionPersonality } from "@/lib/householdCompanions";
import { loadManifestOnly } from "@/lib/plugins";
import { __reloadPersonasForTests } from "@/lib/persona";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { __resetTryDraftForTests, TRY_DRAFT_MESSAGES } from "@/lib/companionTryDraft";
import { PERSONALITY_VERSIONS_KEPT } from "@/lib/companionVersions";
import { resetDb } from "./reset-db";
import { withEngine, tableCounts } from "./turnMachine/modeHarness";

const app = new OpenAPIHono();
app.route("/api/companions", companionsRoutes);
const now = new Date().toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const token = `session-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
const person = (id: string) => db.select().from(people).all().find((row) => row.id === id)!;
async function request(path: string, token: string, method = "GET", body?: unknown) {
  return app.request(`http://localhost/api/companions/${path}`, { method, headers: { "content-type": "application/json", cookie: `session=${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
function make(authorId: string, name = "Versioned") {
  const loaded = loadManifestOnly("rivet");
  if (!loaded.ok || !loaded.value.companion) throw new Error("rivet fixture is unavailable");
  const made = createHouseholdCompanion({ ...loaded.value.companion, display_name: name, audience: "all", tagline: "Original line" }, { display_name: "Author", person_id: authorId });
  if (!made.ok) throw new Error(made.error);
  return made.value.id;
}
const tagline = (id: string) => getHouseholdCompanion(id)?.companion?.tagline;
type Row = { id: string; saved_at: string | null; by_name: string | null; tagline: string | null };
const listed = async (id: string, token: string) => ((await (await request(`${id}/personality-versions`, token)).json()) as { versions: Row[] }).versions;

beforeEach(() => { resetDb(); __resetTryDraftForTests(); __reloadPersonasForTests(); __resetSettingsCacheForTests(); });
afterEach(() => { resetDb(); __resetTryDraftForTests(); __reloadPersonasForTests(); __resetSettingsCacheForTests(); });

describe("personality versions", () => {
  test("a save keeps the previous personality, with its date and who", async () => {
    const author = addPerson("person-cvauthor", "adult"), id = make("person-cvauthor");
    expect(await listed(id, author)).toEqual([]);
    expect((await request(`${id}/save`, author, "POST", { voice_id: "voice-test", personality: "calm" })).status).toBe(200);
    const versions = await listed(id, author);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ tagline: "Original line" });
    expect(versions[0]!.saved_at).toBeTruthy();
    expect((await request(`${id}/save`, author, "POST", { voice_id: "voice-test", personality: "playful" })).status).toBe(200);
    const two = await listed(id, author);
    expect(two).toHaveLength(2);
    expect(two[0]).toMatchObject({ by_name: "person-cvauthor" });
    expect(two[0]!.tagline).toBe(COMPANION_CALM_TAGLINE());
  });

  test("a save that changes no personality field keeps nothing, and at most 20 versions are kept", () => {
    const id = make("person-cvcap");
    expect(saveHouseholdCompanionPersonality(id, { tagline: "Original line" }).ok).toBe(true);
    expect(listCompanionPersonalityVersions(id)).toHaveLength(0);
    for (let i = 1; i <= 25; i += 1) expect(saveHouseholdCompanionPersonality(id, { tagline: `Line ${i}` }, { display_name: "Author", person_id: "person-cvcap" }).ok).toBe(true);
    const kept = listCompanionPersonalityVersions(id);
    expect(kept).toHaveLength(PERSONALITY_VERSIONS_KEPT);
    expect(kept[0]!.fields.tagline).toBe("Line 24");
    expect(kept.at(-1)!.fields.tagline).toBe("Line 5");
  });

  test("preview reads one version without changing anything, and Restore saves it as a new version", async () => {
    const author = addPerson("person-cvrestore", "adult"), id = make("person-cvrestore");
    saveHouseholdCompanionPersonality(id, { tagline: "Second line" }, { display_name: "Author", person_id: "person-cvrestore" });
    saveHouseholdCompanionPersonality(id, { tagline: "Third line" }, { display_name: "Author", person_id: "person-cvrestore" });
    const [newest, oldest] = await listed(id, author);
    expect(newest!.tagline).toBe("Second line"); expect(oldest!.tagline).toBe("Original line");
    const preview = await request(`${id}/personality-versions/${oldest!.id}`, author);
    expect(preview.status).toBe(200);
    expect(((await preview.json()) as { fields: { tagline: string } }).fields.tagline).toBe("Original line");
    expect(tagline(id)).toBe("Third line"); expect(listCompanionPersonalityVersions(id)).toHaveLength(2);
    const restored = await request(`${id}/personality-versions/${oldest!.id}/restore`, author, "POST");
    expect(restored.status).toBe(200);
    expect(tagline(id)).toBe("Original line");
    const after = await listed(id, author);
    expect(after).toHaveLength(3);
    expect(after[0]!.tagline).toBe("Third line");
    expect(after.map((row) => row.tagline)).toContain("Second line");
    expect((await request(`${id}/personality-versions/pv-nothere/restore`, author, "POST")).status).toBe(404);
  });

  test("another person's companion, and a child, cannot read or restore its history; an admin can", async () => {
    const author = addPerson("person-cvown", "adult"), other = addPerson("person-cvother", "adult"), child = addPerson("person-cvchild", "child"), admin = addPerson("person-cvadmin", "admin");
    const id = make("person-cvown");
    saveHouseholdCompanionPersonality(id, { tagline: "Changed" }, { display_name: "Author", person_id: "person-cvown" });
    const [only] = await listed(id, author);
    for (const token of [other, child]) {
      expect((await request(`${id}/personality-versions`, token)).status).toBe(403);
      expect((await request(`${id}/personality-versions/${only!.id}`, token)).status).toBe(403);
      expect((await request(`${id}/personality-versions/${only!.id}/restore`, token, "POST")).status).toBe(403);
    }
    expect(tagline(id)).toBe("Changed");
    expect((await request(`${id}/personality-versions/${only!.id}/restore`, admin, "POST")).status).toBe(200);
    expect(tagline(id)).toBe("Original line");
    expect((await request("hc-nothere/personality-versions", author)).status).toBe(404);
  });

  test("the history goes with the companion's folder", () => {
    const id = make("person-cvfolder");
    saveHouseholdCompanionPersonality(id, { tagline: "Changed" });
    expect(existsSync(join(householdCompanionFolder(id)!, "personality-versions.json"))).toBe(true);
  });
});

describe("draft Try it", () => {
  test("unsaved edits answer in a temporary chat and store nothing: no turns, no memory, no notices, no new version, no change to the companion", async () => {
    const author = person(addAdultId("person-cvtryit")), id = make("person-cvtryit", "Try Me");
    const temporary = resolveOrCreateConversation(author, "chat", undefined, { temporary: true });
    if (!temporary.ok) throw new Error("no temporary chat");
    const before = tableCounts(), savedBefore = JSON.stringify(getHouseholdCompanion(id));
    await withEngine(() => "Hello from the draft.", async (seen) => {
      const result = await runTurnNext(author, "chat", "hi, my sister likes tea", { conversationId: temporary.value.id, tryCompanionId: id, tryDraft: { personality: "custom", tagline: "UNSAVED_DRAFT_TAGLINE", formality: "formal", backstory: "UNSAVED_BACKSTORY" } });
      expect(result.ok).toBe(true);
      if (result.ok) { expect(result.value.reply.text).toBeTruthy(); expect(result.value.answered_by).toBeNull(); }
      const prompts = seen.map((request) => JSON.stringify(request.messages)), prompt = prompts.find((text) => text.includes("You are Try Me"));
      expect(prompt).toBeTruthy();
    });
    expect(tableCounts()).toEqual(before);
    expect(JSON.stringify(getHouseholdCompanion(id))).toBe(savedBefore);
    expect(listCompanionPersonalityVersions(id)).toHaveLength(0);
    expect(existsSync(join(householdCompanionFolder(id)!, "personality-versions.json"))).toBe(false);
  });

  test("a draft session is capped at 20 messages and the 21st is refused with a plain 429", async () => {
    const author = person(addAdultId("person-cvcapx")), id = make("person-cvcapx");
    const temporary = resolveOrCreateConversation(author, "chat", undefined, { temporary: true });
    if (!temporary.ok) throw new Error("no temporary chat");
    const { takeTryDraftMessage } = await import("@/lib/companionTryDraft");
    let clock = Date.now();
    for (let i = 0; i < TRY_DRAFT_MESSAGES; i += 1) { clock += 20_000; expect(takeTryDraftMessage(author.id, id, clock).ok).toBe(true); }
    clock += 20_000;
    expect(takeTryDraftMessage(author.id, id, clock)).toMatchObject({ ok: false, reason: "cap" });
    await withEngine(() => "Hello.", async () => {
      const refused = await runTurnNext(author, "chat", "again", { conversationId: temporary.value.id, tryCompanionId: id, tryDraft: { personality: "calm" } });
      expect(refused).toMatchObject({ ok: false, status: 429, code: "rate_limited" });
    });
  });

  test("sending too fast is refused, and another person's companion or a child cannot be tried with edits", async () => {
    const author = person(addAdultId("person-cvfast")), other = person(addAdultId("person-cvother2")), child = person(addChildId("person-cvkiddo")), id = make("person-cvfast");
    const { takeTryDraftMessage } = await import("@/lib/companionTryDraft");
    for (let i = 0; i < 6; i += 1) expect(takeTryDraftMessage(author.id, id, 5_000 + i).ok).toBe(true);
    expect(takeTryDraftMessage(author.id, id, 5_010)).toMatchObject({ ok: false, reason: "rate" });
    const otherChat = resolveOrCreateConversation(other, "chat", undefined, { temporary: true }), childChat = resolveOrCreateConversation(child, "chat", undefined, { temporary: true });
    if (!otherChat.ok) throw new Error("no chat");
    expect(await runTurnNext(other, "chat", "hi", { conversationId: otherChat.value.id, tryCompanionId: id, tryDraft: { personality: "calm" } })).toMatchObject({ ok: false, status: 403 });
    if (childChat.ok) expect(await runTurnNext(child, "chat", "hi", { conversationId: childChat.value.id, tryCompanionId: id, tryDraft: { personality: "calm" } })).toMatchObject({ ok: false });
  });
});

function addAdultId(id: string) { addPerson(id, "adult"); return id; }
function addChildId(id: string) { addPerson(id, "child"); return id; }
function COMPANION_CALM_TAGLINE() { return require("@/lib/companionPersonality").COMPANION_PERSONALITIES.calm.tagline.replaceAll("{name}", "Versioned").slice(0, 80) as string; }
