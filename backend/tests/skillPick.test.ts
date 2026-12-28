// A skill the person picks in the composer (`skill_id`) reaches that turn's prompt itself, so it applies even when the tool cap drops writing_format, and the reply names it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetRuntimeSkillsForTests, createRuntimeSkill } from "@/lib/runtimeSkills";
import { resetDb } from "./reset-db";
import { owner } from "./support/testAuth";
import { withEngine } from "./turnMachine/modeHarness";

const clean = () => { rmSync(join(dataDir, "runtime-skills"), { recursive: true, force: true }); __resetRuntimeSkillsForTests(); };
beforeEach(() => { resetDb(); clean(); });
afterEach(() => { clean(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const INSTRUCTIONS = "Keep it short and calm. End with the word Goodnight.";
async function setup() {
  const session = await owner();
  const actor = db.select().from(people).all()[0]!;
  const made = createRuntimeSkill(actor, { name: "Bedtime story", when_to_use: "When someone asks for a bedtime story", instructions: INSTRUCTIONS, scope: "personal", child_allowed: false });
  if (!made.ok) throw new Error(made.error);
  return { ...session, skill: made.value };
}
type Seen = { messages: unknown[] }[];
const lastMessage = (seen: Seen) => JSON.stringify(seen.at(-1)!.messages.at(-1));

describe("a skill picked in the composer", () => {
  test("its instructions are in this turn's message and the reply names it; the next turn carries neither", async () => {
    const { client, skill } = await setup();
    let conversation = "";
    await withEngine(() => "Once upon a time. Goodnight.", async (seen) => {
      const response = await client.post("/api/turn", { surface: "chat", text: "a story about a fox", skill_id: skill.id });
      const value = (await response.json()) as { conversation_id: string; answered_by?: { skill?: unknown } };
      conversation = value.conversation_id;
      expect(lastMessage(seen)).toContain(INSTRUCTIONS);
      expect(value.answered_by?.skill).toEqual({ id: skill.id, name: "Bedtime story" });
    });
    const rows = (await (await client.get(`/api/conversations/${conversation}/turns`)).json()) as unknown;
    expect(JSON.stringify(rows)).toContain('"skill":{"id":"' + skill.id);
    await withEngine(() => "Another.", async (seen) => {
      const response = await client.post("/api/turn", { surface: "chat", text: "and another", conversation_id: conversation });
      expect(((await response.json()) as { answered_by?: { skill?: unknown } }).answered_by?.skill).toBeUndefined();
      expect(lastMessage(seen)).not.toContain(INSTRUCTIONS);
    });
  }, 30000);

  test("the stream route reads skill_id too", async () => {
    const { client, skill } = await setup();
    await withEngine(() => "Goodnight.", async (seen) => {
      const text = await (await client.post("/api/turn/stream", { surface: "chat", text: "a story", skill_id: skill.id })).text();
      expect(text).toContain('"skill":{"id":"' + skill.id);
      expect(JSON.stringify(seen.map((r) => r.messages))).toContain(INSTRUCTIONS);
    });
  }, 30000);

  test("the pick list holds only what the person's chat may use", async () => {
    const { client, skill } = await setup();
    const list = async () => ((await (await client.get("/api/runtime-skills/usable")).json()) as { skills: { id: string }[] }).skills.map((item) => item.id);
    expect(await list()).toEqual([skill.id]);
  });

  test("a child's pick list leaves out a skill nobody allowed for children", async () => {
    const { client } = await setup();
    db.update(people).set({ role: "child", birthdate: `${new Date().getFullYear() - 8}-01-01` }).run();
    expect((await (await client.get("/api/runtime-skills/usable")).json()) as unknown).toEqual({ skills: [] });
  });

  test("a skill the person may not use, or an id no skill has, is ignored", async () => {
    const { client, skill } = await setup();
    db.update(people).set({ role: "child", birthdate: `${new Date().getFullYear() - 8}-01-01` }).run();
    for (const id of [skill.id, "rs-00000000"]) {
      await withEngine(() => "Hello.", async (seen) => {
        const value = (await (await client.post("/api/turn", { surface: "chat", text: "a story", skill_id: id })).json()) as { answered_by?: { skill?: unknown } };
        expect(value.answered_by?.skill).toBeUndefined();
        expect(JSON.stringify(seen.map((r) => r.messages))).not.toContain(INSTRUCTIONS);
      });
    }
  }, 30000);
});
