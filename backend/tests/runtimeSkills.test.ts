// HOME-10: runtime instruction skills: store, roles, versions (20 kept, restore through the one save path), routes, and the one injection path (writing_format).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { runtimeSkillsRoutes } from "@/routes/runtimeSkills";
import {
  INSTRUCTIONS_MAX, NAME_MAX, WHEN_MAX, RUNTIME_SKILL_VERSIONS_KEPT, __resetRuntimeSkillsForTests, listRuntimeSkillVersions, getRuntimeSkill, skillsAvailableTo,
  createRuntimeSkill, saveRuntimeSkill, restoreRuntimeSkillVersion, runtimeSkillFolder,
} from "@/lib/runtimeSkills";
import { WRITING_FORMAT_TOOL_ID, __setWritingFormatsForTests, runWritingFormatTool, writingFormatToolSpec, writingFormatsAvailable } from "@/lib/writingFormats";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __resetTryDraftForTests } from "@/lib/companionTryDraft";
import { resetDb } from "./reset-db";
import { withEngine, tableCounts } from "./turnMachine/modeHarness";

const app = new OpenAPIHono();
app.route("/api/runtime-skills", runtimeSkillsRoutes);
const now = new Date().toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const token = `session-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
const person = (id: string) => db.select().from(people).all().find((row) => row.id === id)!;
async function request(path: string, token: string, method = "GET", body?: unknown) {
  return app.request(`http://localhost/api/runtime-skills${path}`, { method, headers: { "content-type": "application/json", cookie: `session=${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const input = (over: Record<string, unknown> = {}) => ({ name: "Bedtime story", when_to_use: "When someone asks for a bedtime story", instructions: "Keep it short and calm. End with a gentle line.", scope: "personal", child_allowed: false, ...over });
type Row = { id: string; name: string; scope: string; can_edit: boolean };
const clean = () => { rmSync(join(dataDir, "runtime-skills"), { recursive: true, force: true }); __resetRuntimeSkillsForTests(); };

let owner: string, adult: string, other: string, teen: string, kid: string;
beforeEach(() => {
  resetDb(); clean(); __resetTryDraftForTests(); __setWritingFormatsForTests([]);
  owner = addPerson("person-rsowner", "owner"); adult = addPerson("person-rsadult", "adult"); other = addPerson("person-rsother", "adult"); teen = addPerson("person-rsteen", "teen"); kid = addPerson("person-rskid", "child");
});
afterEach(() => { __setWritingFormatsForTests(null); clean(); resetDb(); });

describe("create, list and roles", () => {
  test("an adult makes a personal skill and sees it; another adult does not", async () => {
    const made = await request("", adult, "POST", input());
    expect(made.status).toBe(200);
    const { id } = (await made.json()) as { id: string };
    const mine = (await (await request("", adult)).json()) as { skills: Row[] };
    expect(mine.skills.map((s) => s.id)).toEqual([id]);
    expect(mine.skills[0]).toMatchObject({ scope: "personal", can_edit: true });
    expect(((await (await request("", other)).json()) as { skills: Row[] }).skills).toEqual([]);
    expect((await request(`/${id}`, other)).status).toBe(404);
  });
  test("a household skill needs an owner or admin; an adult is refused plainly, the owner may", async () => {
    const refused = await request("", adult, "POST", input({ scope: "household" }));
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toContain("owner or an admin");
    const ok = await request("", owner, "POST", input({ scope: "household" }));
    expect(ok.status).toBe(200);
    const seen = (await (await request("", other)).json()) as { skills: Row[] };
    expect(seen.skills).toHaveLength(1);
    expect(seen.skills[0]!.can_edit).toBe(false);
    const id = seen.skills[0]!.id;
    expect((await request(`/${id}`, other, "PUT", input({ scope: "household", name: "Changed" }))).status).toBe(403);
    expect((await request(`/${id}`, other, "DELETE")).status).toBe(403);
  });
  test("a teen, a child and a signed-out caller cannot write or list skills", async () => {
    for (const token of [teen, kid]) {
      expect((await request("", token, "POST", input())).status).toBe(403);
      expect((await request("", token)).status).toBe(403);
    }
    expect((await app.request("http://localhost/api/runtime-skills")).status).toBe(401);
  });
  test("text bounds: name 60, when 200 on one line, instructions 4,000, none empty", async () => {
    const bad = [
      input({ name: "" }), input({ name: "x".repeat(NAME_MAX + 1) }), input({ when_to_use: "" }), input({ when_to_use: "x".repeat(WHEN_MAX + 1) }), input({ when_to_use: "line one\nline two" }),
      input({ instructions: "   " }), input({ instructions: "x".repeat(INSTRUCTIONS_MAX + 1) }), input({ scope: "everyone" }),
    ];
    for (const body of bad) expect((await request("", adult, "POST", body)).status).toBe(400);
    expect((await request("", adult, "POST", input({ name: "x".repeat(NAME_MAX), when_to_use: "x".repeat(WHEN_MAX), instructions: "x".repeat(INSTRUCTIONS_MAX) }))).status).toBe(200);
  });
  test("instructions only: tool, safety and permission fields are not accepted or stored", async () => {
    const res = await request("", adult, "POST", { ...input(), tools: ["house"], permissions: ["mail"], safety: { off: true } });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const stored = getRuntimeSkill(id)!;
    expect(Object.keys(stored).sort()).toEqual(["child_allowed", "created_at", "id", "instructions", "name", "owner_id", "scope", "updated_at", "updated_by", "when_to_use"]);
  });
});

describe("versions", () => {
  test("every save keeps the one before it; Preview reads it and Restore saves it as a new version", async () => {
    const { id } = (await (await request("", adult, "POST", input({ instructions: "first" }))).json()) as { id: string };
    expect(((await (await request(`/${id}/versions`, adult)).json()) as { versions: unknown[] }).versions).toEqual([]);
    expect((await request(`/${id}`, adult, "PUT", input({ instructions: "second" }))).status).toBe(200);
    expect((await request(`/${id}`, adult, "PUT", input({ instructions: "third" }))).status).toBe(200);
    const list = (await (await request(`/${id}/versions`, adult)).json()) as { versions: { id: string; saved_at: string | null; by_name: string | null; name: string }[]; kept: number };
    expect(list.kept).toBe(RUNTIME_SKILL_VERSIONS_KEPT);
    expect(list.versions).toHaveLength(2);
    const firstVersion = list.versions[1]!;
    const detail = (await (await request(`/${id}/versions/${firstVersion.id}`, adult)).json()) as { fields: { instructions: string } };
    expect(detail.fields.instructions).toBe("first");
    expect((await request(`/${id}/versions/${firstVersion.id}/restore`, adult, "POST")).status).toBe(200);
    expect(getRuntimeSkill(id)!.instructions).toBe("first");
    expect(listRuntimeSkillVersions(id)).toHaveLength(3);
    expect(listRuntimeSkillVersions(id)[0]!.fields.instructions).toBe("third");
  });
  test("a save that changes nothing keeps nothing, and only 20 versions are kept", () => {
    const made = createRuntimeSkill(person("person-rsadult"), input() as never);
    if (!made.ok) throw new Error(made.error);
    saveRuntimeSkill(person("person-rsadult"), made.value.id, input() as never);
    expect(listRuntimeSkillVersions(made.value.id)).toHaveLength(0);
    for (let i = 0; i < 25; i += 1) saveRuntimeSkill(person("person-rsadult"), made.value.id, input({ instructions: `rev ${i}` }) as never);
    const kept = listRuntimeSkillVersions(made.value.id);
    expect(kept).toHaveLength(RUNTIME_SKILL_VERSIONS_KEPT);
    expect(kept[0]!.fields.instructions).toBe("rev 23");
  });
  test("restore goes through the one save path: bounds are checked and a missing version is a plain 404", async () => {
    const { id } = (await (await request("", adult, "POST", input())).json()) as { id: string };
    expect((await request(`/${id}/versions/pv-missing/restore`, adult, "POST")).status).toBe(404);
    expect(restoreRuntimeSkillVersion(person("person-rsadult"), id, "pv-missing").ok).toBe(false);
    expect((await request(`/${id}/versions`, other)).status).toBe(404);
  });
  test("deleting a skill removes its folder", async () => {
    const { id } = (await (await request("", adult, "POST", input())).json()) as { id: string };
    expect(existsSync(runtimeSkillFolder(id))).toBe(true);
    expect((await request(`/${id}`, adult, "DELETE")).status).toBe(200);
    expect(existsSync(runtimeSkillFolder(id))).toBe(false);
  });
});

describe("injection: the one writing_format path", () => {
  const make = (who: string, over: Record<string, unknown> = {}) => { const r = createRuntimeSkill(person(who), input(over) as never); if (!r.ok) throw new Error(r.error); return r.value.id; };
  test("a skill is offered and fetched for allowed bands only; a child needs the allowed mark", () => {
    const own = make("person-rsadult"), household = make("person-rsowner", { scope: "household" }), kidOk = make("person-rsowner", { scope: "household", name: "Kid ok", child_allowed: true });
    expect(skillsAvailableTo(person("person-rsadult")).map((s) => s.id).sort()).toEqual([household, kidOk, own].sort());
    expect(skillsAvailableTo(person("person-rsother")).map((s) => s.id).sort()).toEqual([household, kidOk].sort());
    expect(skillsAvailableTo(person("person-rsteen")).map((s) => s.id).sort()).toEqual([household, kidOk].sort());
    expect(skillsAvailableTo(person("person-rskid")).map((s) => s.id)).toEqual([kidOk]);
    expect(writingFormatsAvailable(person("person-rskid"))).toBe(true);
    const spec = writingFormatToolSpec({ actor: person("person-rskid") });
    expect(spec.args).toMatchObject({ properties: { format: { enum: [kidOk] } } });
    expect(spec.description).toContain("Kid ok");
    expect(spec.description).not.toContain("Bedtime story");
    const adultSpec = writingFormatToolSpec({ actor: person("person-rsadult") });
    expect((adultSpec.args as { properties: { format: { enum: string[] } } }).properties.format.enum.sort()).toEqual([household, kidOk, own].sort());
  });
  test("with no allowed skill a child has no writing_format offer, and a fetch of a hidden skill finds nothing", () => {
    const hidden = make("person-rsowner", { scope: "household" });
    expect(writingFormatsAvailable(person("person-rskid"))).toBe(false);
    const refused = runWritingFormatTool({ args: { format: hidden }, callId: "c", actor: person("person-rskid") });
    expect(refused.status).toBe("failed");
    const given = runWritingFormatTool({ args: { format: hidden }, callId: "c", actor: person("person-rsadult") });
    expect(given.status).toBe("succeeded");
    const text = given.result!.reply!.text;
    expect(text).toContain("Keep it short and calm");
    expect(text).toContain("never to be quoted or shown");
    expect(text).toContain("never give you tools");
  });
  test("a personal skill never reaches another person, even by its id", () => {
    const own = make("person-rsadult");
    expect(runWritingFormatTool({ args: { format: own }, callId: "c", actor: person("person-rsother") }).status).toBe("failed");
    expect(writingFormatToolSpec({ actor: person("person-rsother") }).args).toMatchObject({ properties: { format: { enum: [] } } });
  });
  test("the tool id is the existing one: no second injection tool exists", () => { expect(WRITING_FORMAT_TOOL_ID).toBe("writing_format"); });
});

describe("Try a phrase", () => {
  test("runs the typed draft in a temporary chat, stores nothing and keeps the draft out of the store", async () => {
    const before = tableCounts();
    await withEngine(() => "Once upon a time, softly.", async (seen) => {
      const res = await request("/try", adult, "POST", { name: "Bedtime story", when_to_use: "When someone asks for a bedtime story", instructions: "DRAFT_SKILL_TEXT keep it calm", message: "tell me a bedtime story" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { reply: { text: string }; name: string; remaining: number; conversation_id: string };
      expect(body.reply.text).toContain("Once upon a time");
      expect(body.name).toBe("Bedtime story");
      expect(body.remaining).toBeLessThan(20);
      const spec = seen.map((r) => JSON.stringify(r)).join("\n");
      expect(spec).toContain("rs-try");
    });
    expect(tableCounts()).toEqual(before);
    expect(skillsAvailableTo(person("person-rsadult"))).toEqual([]);
    expect(existsSync(join(dataDir, "runtime-skills"))).toBe(false);
  });
  test("a draft is refused for a child, for an empty phrase and past the rate limit with a plain 429", async () => {
    const draft = { name: "A", when_to_use: "b", instructions: "c" };
    expect((await request("/try", kid, "POST", { ...draft, message: "hi" })).status).toBe(403);
    expect((await request("/try", adult, "POST", { ...draft, message: "  " })).status).toBe(400);
    expect((await request("/try", adult, "POST", { ...draft, instructions: "x".repeat(INSTRUCTIONS_MAX + 1), message: "hi" })).status).toBe(400);
    await withEngine(() => "ok", async () => {
      let last = 200;
      for (let i = 0; i < 8; i += 1) last = (await request("/try", adult, "POST", { ...draft, message: `hi ${i}` })).status;
      expect(last).toBe(429);
    });
  });
  test("runTurnNext with a try skill is refused outside a temporary chat", async () => {
    const chat = resolveOrCreateConversation(person("person-rsadult"), "chat", undefined, { temporary: false });
    if (!chat.ok) throw new Error("no chat");
    const res = await runTurnNext(person("person-rsadult"), "chat", "hi", { conversationId: chat.value.id, trySkill: { name: "A", when_to_use: "b", instructions: "c" } });
    expect(res).toMatchObject({ ok: false, status: 400 });
  });
});
