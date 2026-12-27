// HOME-10: a saved skill learns from its owner's corrections in chat. The model decides (it calls `writing_format` with `correction`); code
// only checks who may change the skill, keeps the text before it, and shows the change so it can be undone.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { packageStatus, people } from "@/db/schema";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import {
  INSTRUCTIONS_MAX, __resetRuntimeSkillsForTests, createRuntimeSkill, getRuntimeSkill, listRuntimeSkillVersions, restoreRuntimeSkillVersion,
} from "@/lib/runtimeSkills";
import { __setWritingFormatsForTests, runWritingFormatTool, writingFormatToolSpec, WRITING_FORMAT_TOOL_ID } from "@/lib/writingFormats";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import { startRecordingProxy } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";

const now = new Date().toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
}
const person = (id: string) => db.select().from(people).all().find((row) => row.id === id)!;
const clean = () => { rmSync(join(dataDir, "runtime-skills"), { recursive: true, force: true }); __resetRuntimeSkillsForTests(); };
const make = (by: string, over: Record<string, unknown> = {}) => {
  const made = createRuntimeSkill(person(by), { name: "Bedtime story", when_to_use: "When someone asks for a bedtime story", instructions: "Tell a calm story.", scope: "personal", child_allowed: false, ...over });
  if (!made.ok) throw new Error(made.error);
  return made.value.id;
};
const correct = (by: string, format: string, correction: string, canCorrect = true) =>
  runWritingFormatTool({ args: { format, correction }, callId: "c", actor: person(by), canCorrect });

beforeEach(() => {
  resetDb(); clean(); __setWritingFormatsForTests([]);
  addPerson("person-scowner", "owner"); addPerson("person-scadult", "adult"); addPerson("person-scteen1", "teen");
});
afterEach(() => { __setWritingFormatsForTests(null); clean(); resetDb(); });

describe("a correction in chat", () => {
  test("changes the owner's skill, shows it, keeps the text before it and can be undone", () => {
    const id = make("person-scadult");
    const outcome = correct("person-scadult", id, "Keep it shorter.");
    expect(outcome.status).toBe("succeeded");
    expect(outcome.result!.reply!.text).toContain("Keep it shorter.");
    expect(getRuntimeSkill(id)!.instructions).toBe("Tell a calm story.\n- Keep it shorter.");
    expect(getRuntimeSkill(id)!.correction).toBe("Keep it shorter.");
    const [before] = listRuntimeSkillVersions(id);
    expect(before!.fields.instructions).toBe("Tell a calm story.");
    expect(restoreRuntimeSkillVersion(person("person-scadult"), id, before!.id).ok).toBe(true);
    expect(getRuntimeSkill(id)).toMatchObject({ instructions: "Tell a calm story.", correction: null });
  });
  test("the same correction twice is added once, and line breaks cannot add more lines", () => {
    const id = make("person-scadult");
    correct("person-scadult", id, "Keep it\nshorter.");
    correct("person-scadult", id, "Keep it shorter.");
    expect(getRuntimeSkill(id)!.instructions).toBe("Tell a calm story.\n- Keep it shorter.");
    expect(listRuntimeSkillVersions(id)).toHaveLength(1);
  });
  test("only the skill's owner changes it: not an admin, another adult or a teen, even on a household skill", () => {
    const id = make("person-scowner", { scope: "household" });
    for (const by of ["person-scadult", "person-scteen1"]) {
      expect(correct(by, id, "Shout.").result!.reply!.text).toContain("was not changed");
    }
    const personal = make("person-scadult", { name: "Mine" });
    expect(correct("person-scowner", personal, "Shout.").status).toBe("failed");
    expect(getRuntimeSkill(id)!.instructions).toBe("Tell a calm story.");
    expect(getRuntimeSkill(personal)!.instructions).toBe("Tell a calm story.");
  });
  test("nothing is saved when the turn may not save, when it is too long, or past the instructions limit", () => {
    const id = make("person-scadult");
    expect(correct("person-scadult", id, "Shorter.", false).result!.reply!.text).toContain("was not changed");
    expect(correct("person-scadult", id, "x".repeat(201)).result!.reply!.text).toContain("was not changed");
    const full = make("person-scadult", { name: "Full", instructions: "y".repeat(INSTRUCTIONS_MAX) });
    expect(correct("person-scadult", full, "Shorter.").result!.reply!.text).toContain("was not changed");
    expect(getRuntimeSkill(id)!.instructions).toBe("Tell a calm story.");
    expect(getRuntimeSkill(full)!.instructions).toHaveLength(INSTRUCTIONS_MAX);
  });
  test("`correction` is offered only to someone who owns a skill", () => {
    make("person-scowner", { scope: "household" });
    expect(writingFormatToolSpec({ actor: person("person-scadult") }).args).not.toHaveProperty("properties.correction");
    expect(writingFormatToolSpec({ actor: person("person-scowner") }).args).toHaveProperty("properties.correction");
    expect(writingFormatToolSpec({ actor: person("person-scowner"), trySkill: { name: "A", when_to_use: "b", instructions: "c" } }).args).not.toHaveProperty("properties.correction");
  });
  test("a whole chat turn: the model's call saves the correction", async () => {
    const id = make("person-scadult");
    const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
    let called = false;
    const stub = startStubLlmServer(0, {
      scriptedChatReply: () => "I will keep it shorter.",
      scriptedToolCalls: (request) => {
        if (called || !request.tools?.some((tool) => tool.function.name === WRITING_FORMAT_TOOL_ID)) return undefined;
        called = true;
        return [{ id: "call-1", type: "function" as const, function: { name: WRITING_FORMAT_TOOL_ID, arguments: JSON.stringify({ format: id, correction: "Keep it shorter." }) } }];
      },
    });
    const proxy = startRecordingProxy(stub.url);
    process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
    __resetLlmSupervisorForTests();
    __setToolOfferOverridesForTests([WRITING_FORMAT_TOOL_ID]);
    try {
      // Room under the 16-tool cap: on a full set `assistant` takes writing_format's place (RULES.md, assistant amendment).
      for (const packageId of ["almanac-date", "almanac-time", "convert", "math", "timer", "weather"]) db.insert(packageStatus).values({ packageId, status: "disabled" }).run();
      const res = await runTurnNext(person("person-scadult"), "chat", "next time keep it shorter");
      expect(res.ok).toBe(true);
      expect(called).toBe(true);
      expect(getRuntimeSkill(id)!.instructions).toContain("Keep it shorter.");
    } finally {
      __setToolOfferOverridesForTests(null);
      proxy.stop();
      await stub.stop();
      delete process.env.MAIPAI_LLAMA_SERVER_URL;
    }
  });
});
