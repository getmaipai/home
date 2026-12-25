// HOME-10 history proof: saving 25 times keeps every earlier version, and Restore adds a new head and never removes one.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { runtimeSkillsRoutes } from "@/routes/runtimeSkills";
import { __resetRuntimeSkillsForTests, listRuntimeSkillVersions, getRuntimeSkill } from "@/lib/runtimeSkills";
import { __setWritingFormatsForTests } from "@/lib/writingFormats";
import { resetDb } from "./reset-db";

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
const input = (over: Record<string, unknown> = {}) => ({ name: "Bedtime story", when_to_use: "When someone asks for a bedtime story", instructions: "Keep it short and calm.", scope: "personal", child_allowed: false, ...over });
const clean = () => { rmSync(join(dataDir, "runtime-skills"), { recursive: true, force: true }); __resetRuntimeSkillsForTests(); };
let adult: string, teen: string;
beforeEach(() => { resetDb(); clean(); __setWritingFormatsForTests([]); adult = addPerson("person-rsadult", "adult"); teen = addPerson("person-rsteen", "teen"); });
afterEach(() => { __setWritingFormatsForTests(null); clean(); resetDb(); });

describe("HOME-10 history is never destroyed", () => {
  test("25 saves keep 25 earlier versions; restoring the oldest adds a head and removes nothing", async () => {
    const { id } = (await (await request("", adult, "POST", input({ instructions: "rev 0" }))).json()) as { id: string };
    for (let i = 1; i <= 25; i += 1) expect((await request(`/${id}`, adult, "PUT", input({ instructions: `rev ${i}` }))).status).toBe(200);
    const list = (await (await request(`/${id}/versions`, adult)).json()) as { versions: { id: string }[] };
    expect(list.versions).toHaveLength(25);
    const oldest = list.versions[24]!;
    expect(((await (await request(`/${id}/versions/${oldest.id}`, adult)).json()) as { fields: { instructions: string } }).fields.instructions).toBe("rev 0");
    expect((await request(`/${id}/versions/${oldest.id}/restore`, adult, "POST")).status).toBe(200);
    expect(getRuntimeSkill(id)!.instructions).toBe("rev 0");
    const after = listRuntimeSkillVersions(id);
    expect(after).toHaveLength(26);
    expect(after[0]!.fields.instructions).toBe("rev 25");
    expect(after.some((v) => v.id === oldest.id)).toBe(true);
  });
  test("a teen cannot list or restore history", async () => {
    const { id } = (await (await request("", adult, "POST", input())).json()) as { id: string };
    expect((await request(`/${id}/versions`, teen)).status).toBe(403);
    expect((await request(`/${id}/versions/sv-x/restore`, teen, "POST")).status).toBe(403);
  });
});
