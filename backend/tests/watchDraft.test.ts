import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { app } from "@/app";
import { db } from "@/db";
import { people, personalWatches, sessions } from "@/db/schema";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { draftWatch, parseWatchDraft, WATCH_SOURCES } from "@/lib/watchDraft";
import { addPersonalWatch, listPersonalWatches, pausePersonalWatch, removePersonalWatch, updatePersonalWatch } from "@/lib/personalWatches";
import { assistantToolSpec, assistantVerdict, runAssistantTool } from "@/lib/assistant/tool";

beforeEach(() => resetDb());

const good = { title: "School and Friday", what_to_check: "Tell me if the school emails about Friday.", source: "mail" as "mail" | "calendar" | null, about: "Friday", from: "the school" as string | null, every_hours: 4, daily_cap: 1, unsupported_reason: null as string | null };
const reply = (value: unknown) => async () => ({ ok: true as const, text: typeof value === "string" ? value : JSON.stringify(value) });
const count = () => db.select().from(personalWatches).all().length;

describe("parseWatchDraft", () => {
  const table: Array<[string, unknown, "draft" | "unsupported" | "error"]> = [
    ["a full mail draft", good, "draft"],
    ["a calendar draft", { ...good, source: "calendar", from: null, about: "dentist" }, "draft"],
    ["every_hours and daily_cap missing take 4 and 1", { ...good, every_hours: undefined, daily_cap: undefined }, "draft"],
    ["every_hours 0 is refused", { ...good, every_hours: 0 }, "error"],
    ["every_hours 25 is refused", { ...good, every_hours: 25 }, "error"],
    ["every_hours 1.5 is refused", { ...good, every_hours: 1.5 }, "error"],
    ["daily_cap 0 is refused", { ...good, daily_cap: 0 }, "error"],
    ["an empty sentence is refused", { ...good, what_to_check: "  " }, "error"],
    ["a mail draft with nothing to look for is refused", { ...good, about: "" }, "error"],
    ["a title over 80 characters is refused", { ...good, title: "x".repeat(81) }, "error"],
    ["a source Home has no connector for is unsupported", { ...good, source: "slack", unsupported_reason: null }, "unsupported"],
    ["a stated reason is unsupported", { ...good, source: null, unsupported_reason: "Home cannot read your bank." }, "unsupported"],
    ["not an object", "[]", "error"],
    ["not JSON", "here is your watch!", "error"],
  ];
  for (const [name, value, kind] of table) {
    test(name, () => {
      const result = parseWatchDraft(typeof value === "string" ? value : JSON.stringify(value));
      expect(result.ok ? (result.draft.unsupported_reason ? "unsupported" : "draft") : "error").toBe(kind);
      if (kind === "error") expect(result.ok ? "" : result.error).toMatch(/[a-z]/);
    });
  }
  test("defaults and the supported source kinds", () => {
    const result = parseWatchDraft(JSON.stringify({ ...good, every_hours: undefined, daily_cap: undefined }));
    expect(result.ok && result.draft.every_hours).toBe(4);
    expect(result.ok && result.draft.daily_cap).toBe(1);
    expect([...WATCH_SOURCES]).toEqual(["mail", "calendar"]);
  });
  test("an unsupported draft never carries a source", () => {
    const result = parseWatchDraft(JSON.stringify({ ...good, source: "slack" }));
    expect(result.ok && result.draft.source).toBeNull();
    expect(result.ok && result.draft.unsupported_reason).toMatch(/mail|calendar/i);
  });
});

describe("draftWatch", () => {
  test("turns a sentence into a draft and writes nothing", async () => {
    const { owner } = createBenchPeople();
    const seen: string[] = [];
    const result = await draftWatch("tell me if the school emails about Friday", owner, { complete: (async (messages: Array<{ content: string }>) => { seen.push(messages.map((m) => m.content).join("\n")); return { ok: true, text: JSON.stringify(good) }; }) as never });
    expect(result).toEqual({ ok: true, draft: { ...good } });
    expect(seen.join("")).toContain("the school emails about Friday");
    expect(count()).toBe(0);
  });
  test("a sentence about a source Home cannot read creates nothing and says why", async () => {
    const { owner } = createBenchPeople();
    const result = await draftWatch("tell me if my bank texts me", owner, { complete: reply({ ...good, source: null, about: "", unsupported_reason: "Home cannot read your text messages yet. It can watch your mail or your calendar." }) });
    expect(result.ok && result.draft.unsupported_reason).toContain("text messages");
    expect(result.ok && result.draft.source).toBeNull();
    expect(count()).toBe(0);
  });
  test("invalid JSON and a failed completion give plain words and create nothing", async () => {
    const { owner } = createBenchPeople();
    const bad = await draftWatch("tell me about Friday", owner, { complete: reply("sure thing") });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toMatch(/could not|try again/i);
    const down = await draftWatch("tell me about Friday", owner, { complete: (async () => ({ ok: false, unavailable: true, failureKind: "offline" })) as never });
    expect(down.ok).toBe(false);
    expect(!down.ok && down.status).toBe(503);
    expect(count()).toBe(0);
  });
  test("a child and an empty sentence are refused before any completion", async () => {
    const { owner, child } = createBenchPeople() as never as { owner: never; child: never };
    let calls = 0;
    const deps = { complete: (async () => { calls += 1; return { ok: true, text: "{}" }; }) as never };
    const kid = await draftWatch("tell me if the school emails", child, deps);
    expect(!kid.ok && kid.status).toBe(403);
    const empty = await draftWatch("   ", owner, deps);
    expect(!empty.ok && empty.status).toBe(400);
    expect(calls).toBe(0);
  });
});

describe("the store", () => {
  test("add keeps the new fields, update changes them, pause holds, remove works while paused", () => {
    const { owner, child } = createBenchPeople();
    const id = addPersonalWatch(owner.id, { source: "mail", about: "Friday", from: "the school", title: "School", whatToCheck: "Tell me if the school emails about Friday.", everyHours: 4, dailyCap: 1 })!;
    let row = listPersonalWatches(owner.id)[0]!;
    expect([row.title, row.whatToCheck, row.everyHours, row.dailyCap, row.lastCheckedAt]).toEqual(["School", "Tell me if the school emails about Friday.", 4, 1, null]);
    expect(addPersonalWatch(child.id, { source: "mail", about: "x", from: null })).toBeNull();
    expect(updatePersonalWatch(child.id, id, { title: "Mine now" })).toBe(false);
    expect(updatePersonalWatch(owner.id, id, { title: "School mail", everyHours: 6, dailyCap: 2, whatToCheck: "Tell me if the school writes about Friday.", about: "Fri" })).toBe(true);
    row = listPersonalWatches(owner.id)[0]!;
    expect([row.title, row.everyHours, row.dailyCap, row.about]).toEqual(["School mail", 6, 2, "Fri"]);
    expect(pausePersonalWatch(owner.id, id, true)).toBe(true);
    expect(listPersonalWatches(owner.id)[0]!.status).toBe("paused");
    expect(pausePersonalWatch(owner.id, id, false)).toBe(true);
    expect(listPersonalWatches(owner.id)[0]!.status).toBe("active");
    expect(pausePersonalWatch(owner.id, id, true)).toBe(true);
    expect(removePersonalWatch(owner.id, id)).toBe(true);
    expect(listPersonalWatches(owner.id)[0]!.status).toBe("stopped");
  });
});

const now = new Date().toISOString();
function signIn(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const token = `session-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
const call = (method: string, path: string, token: string, body?: unknown) => app.request(`http://localhost${path}`, { method, headers: { cookie: `session=${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

describe("routes", () => {
  test("a child cannot draft, create, list, edit or pause; and sees none of an adult's watches", async () => {
    const adult = signIn("w-adult", "adult");
    const kid = signIn("w-child", "child");
    const created = await call("POST", "/api/personal-watches", adult, { ...good, unsupported_reason: undefined });
    expect(created.status).toBe(200);
    const { id } = await created.json() as { id: string };
    for (const [method, path, body] of [["POST", "/api/watches/draft", { text: "tell me if the school emails" }], ["POST", "/api/personal-watches", good], ["GET", "/api/personal-watches", undefined], ["PATCH", `/api/personal-watches/${id}`, { title: "x" }], ["POST", `/api/personal-watches/${id}/pause`, { paused: true }], ["POST", `/api/personal-watches/${id}/stop`, undefined]] as const) {
      expect((await call(method, path, kid, body)).status).toBe(403);
    }
    expect(listPersonalWatches("w-adult")[0]!.status).toBe("active");
  });
  test("an adult creates, lists, edits, pauses and deletes through the routes; another adult cannot touch it", async () => {
    const adult = signIn("w-a", "adult");
    const other = signIn("w-b", "adult");
    const { id } = await (await call("POST", "/api/personal-watches", adult, { ...good, unsupported_reason: undefined })).json() as { id: string };
    const listed = await (await call("GET", "/api/personal-watches", adult)).json() as Array<Record<string, unknown>>;
    expect(listed[0]).toMatchObject({ id, title: "School and Friday", what_to_check: good.what_to_check, every_hours: 4, daily_cap: 1, last_checked_at: null, last_notice_at: null, status: "active" });
    expect((await call("PATCH", `/api/personal-watches/${id}`, other, { title: "no" })).status).toBe(404);
    expect((await call("PATCH", `/api/personal-watches/${id}`, adult, { title: "Renamed", every_hours: 8 })).status).toBe(200);
    expect((await call("PATCH", `/api/personal-watches/${id}`, adult, { every_hours: 99 })).status).toBe(400);
    expect((await call("POST", `/api/personal-watches/${id}/pause`, adult, { paused: true })).status).toBe(200);
    expect(((await (await call("GET", "/api/personal-watches", adult)).json()) as Array<{ status: string; title: string; every_hours: number }>)[0]).toMatchObject({ status: "paused", title: "Renamed", every_hours: 8 });
    expect(((await (await call("GET", "/api/personal-watches", other)).json()) as unknown[]).length).toBe(0);
    expect((await call("POST", `/api/personal-watches/${id}/stop`, adult)).status).toBe(200);
  });
  test("creating from an unsupported draft or an invalid body is refused and writes nothing", async () => {
    const adult = signIn("w-c", "adult");
    expect((await call("POST", "/api/personal-watches", adult, { ...good, source: "slack" })).status).toBe(400);
    expect((await call("POST", "/api/personal-watches", adult, { ...good, unsupported_reason: "no" })).status).toBe(400);
    expect((await call("POST", "/api/personal-watches", adult, { title: "x" })).status).toBe(400);
    expect(count()).toBe(0);
  });
  test("drafting with no model reachable answers in plain words and writes nothing", async () => {
    const adult = signIn("w-d", "adult");
    const response = await call("POST", "/api/watches/draft", adult, { text: "tell me if the school emails about Friday" });
    expect([503, 422]).toContain(response.status);
    expect(((await response.json()) as { error: string }).error).toMatch(/try again|could not/i);
    expect((await call("POST", "/api/watches/draft", adult, { text: "" })).status).toBe(400);
    expect(count()).toBe(0);
  });
});

describe("the assistant tool watch_create", () => {
  const args = { action: "watch_create", title: good.title, what_to_check: good.what_to_check, source: "mail", about: "Friday", from: "the school", every_hours: 4, daily_cap: 1 };
  test("is in the tool spec and must ask first, naming the whole draft", () => {
    const { owner } = createBenchPeople();
    const spec = assistantToolSpec();
    expect((spec.args as { properties: { action: { enum: string[] } } }).properties.action.enum).toContain("watch_create");
    const verdict = assistantVerdict({ actor: owner, args, tainted: false, adult: true, sources: [] });
    expect(verdict.allow).toBe(false);
    expect(!verdict.allow && verdict.reason === "confirm_needed" && verdict.prompt).toContain("every 4 hours");
    expect(!verdict.allow && verdict.reason === "confirm_needed" && verdict.prompt).toContain(good.what_to_check);
    expect(count()).toBe(0);
  });
  test("an invalid draft cannot be confirmed, and a child is refused", () => {
    const { owner, child } = createBenchPeople();
    const bad = assistantVerdict({ actor: owner, args: { ...args, every_hours: 99 }, tainted: false, adult: true, sources: [] });
    expect(!bad.allow && bad.reason).toBe("not_available");
    const kid = assistantVerdict({ actor: child, args, tainted: false, adult: false, sources: [] });
    expect(!kid.allow && kid.reason).toBe("not_available");
  });
  test("after the yes it creates through the same store", async () => {
    const { owner } = createBenchPeople();
    const out = await runAssistantTool({ actor: owner, args: args as never, callId: "c1", companionId: "companion-1" });
    expect(out.status).toBe("succeeded");
    expect(JSON.stringify(out)).toContain("Saved");
    const row = listPersonalWatches(owner.id)[0]!;
    expect([row.title, row.whatToCheck, row.source, row.about, row.from, row.everyHours, row.dailyCap, row.status]).toEqual([good.title, good.what_to_check, "mail", "Friday", "the school", 4, 1, "active"]);
  });
});

describe("the daytime check honors each watch's own schedule", () => {
  test("paused watches are not read; the interval and last checked time come from the watch", async () => {
    const { owner } = createBenchPeople();
    const { linkAccount } = await import("@/lib/accounts/store");
    const { checkDuePersonalWatches } = await import("@/lib/personalWatches");
    linkAccount(owner.id, { provider: "imap", account: "sage@example.test", secret: "secret", auth: "password", verbs: ["mail_read"], provenance: "test" });
    const id = addPersonalWatch(owner.id, { source: "mail", about: "Friday", from: null, everyHours: 6, dailyCap: 1 })!;
    let reads = 0;
    const openMail = (async () => ({ search: async () => { reads += 1; return [1, 2].map((n) => ({ id: `m${n}`, from: "office@example.com", subject: `Friday ${n}`, date: "2026-12-21", unread: true })); }, close: async () => undefined })) as never;
    const noon = new Date(new Date().getFullYear() + 1, 5, 10, 12);
    const notices: unknown[] = [];
    const deps = (at: Date) => ({ now: () => at, openMail, notify: (async (...a: unknown[]) => { notices.push(a); }) as never });
    pausePersonalWatch(owner.id, id, true);
    await checkDuePersonalWatches(deps(noon));
    expect(reads).toBe(0);
    db.update(personalWatches).set({ status: "active", nextCheckAt: noon.toISOString() }).run();
    await checkDuePersonalWatches(deps(noon));
    const row = listPersonalWatches(owner.id)[0]!;
    expect(reads).toBe(1);
    expect(row.lastCheckedAt).toBe(noon.toISOString());
    expect(new Date(row.nextCheckAt).getTime() - noon.getTime()).toBe(6 * 3_600_000);
    expect(notices).toHaveLength(1);
    // The cap of 1 a day holds even when another finding is waiting.
    await checkDuePersonalWatches(deps(new Date(noon.getTime() + 6 * 3_600_000)));
    expect(notices).toHaveLength(1);
  });
});
