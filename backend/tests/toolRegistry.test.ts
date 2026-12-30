// The tool registry: a tool is declared once, with everything the turn needs to know about it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { VIRTUAL_TOOL_REGISTRY } from "@/lib/projects/tool";
import { REGISTERED_TOOLS, registeredRefusal, registeredTool } from "@/lib/toolRegistry";

const MINIMUM = 10;
/** The constant each tool's id goes by, so the old hand-written branches can be searched for. */
const CONSTANTS: Record<string, string> = {
  self_knowledge: "SELF_KNOWLEDGE_TOOL_ID", uptime: "UPTIME_TOOL_ID", paperless: "PAPERLESS_TOOL_ID", voiceover: "VOICEOVER_TOOL_ID",
  change_voice: "CHANGE_VOICE_TOOL_ID", make_inspired_voice: "MAKE_INSPIRED_VOICE_TOOL_ID", write_prompt: "WRITE_PROMPT_TOOL_ID",
  "video.frame_to_picture": "FRAME_TO_PICTURE_TOOL_ID", read_item: "READ_ITEM_TOOL_ID", writing_format: "WRITING_FORMAT_TOOL_ID",
};
const source = (path: string) => readFileSync(join(import.meta.dir, "..", "src", "lib", path), "utf8");

describe("tool registry", () => {
  test("holds the registered tools, each once", () => {
    expect(REGISTERED_TOOLS.length).toBeGreaterThanOrEqual(MINIMUM);
    expect(new Set(REGISTERED_TOOLS.map((tool) => tool.id)).size).toBe(REGISTERED_TOOLS.length);
  });

  test("every entry has the full record", () => {
    for (const tool of REGISTERED_TOOLS) {
      const spec = tool.spec();
      expect(spec.id).toBe(tool.id);
      expect(spec.description.length).toBeGreaterThan(0);
      expect(typeof spec.args).toBe("object");
      expect(typeof tool.turnSpec).toBe("function");
      if (tool.offer.mode === "off") expect(tool.offer.reason).toBeTruthy(); // added to the turn by budget.ts itself
      else if (tool.offer.mode === "conditional") {
        expect(tool.offer.gate).toBeTruthy();
        expect(tool.offer.bench_row).toBeTruthy();
      }
      expect(typeof tool.who.roles === "string" || tool.who.roles.length > 0).toBe(true);
      expect(tool.who.flag === null || typeof tool.who.flag === "string").toBe(true);
      expect(["read", "write", "by_action"]).toContain(tool.access);
      expect(["none", "tool_undo"]).toContain(tool.undo);
      expect(["none", "confirm", "spend"]).toContain(tool.approval);
      expect(["self", "none"]).toContain(tool.audit);
      if (tool.decides !== "registry") continue;
      expect(["allow", "refuse"]).toContain(tool.taint);
      expect(["format_not_here", "video_not_here", "item_not_here"]).toContain(tool.refusal);
    }
  });

  test("no registered tool is also declared by the old path", () => {
    for (const tool of REGISTERED_TOOLS) {
      if (tool.offer.mode === "off") continue;
      const listed = VIRTUAL_TOOL_REGISTRY.filter((entry) => entry.id === tool.id);
      expect(listed.length).toBe(1);
      expect(listed[0]!.spec).toBe(tool.spec);
      expect(listed[0]!.offer).toBe(tool.offer);
      const constant = CONSTANTS[tool.id];
      if (!constant) continue;
      expect(source("projects/tool.ts")).not.toContain(`id: ${constant},`);
      expect(source("turnMachine/nodes/policy.ts")).not.toContain(`call.tool === ${constant}`);
      expect(source("turnMachine/nodes/model.ts")).not.toContain(`id === ${constant}`);
    }
  });

  test("the turn refuses a tool it did not offer, or a role the entry does not allow", () => {
    for (const tool of REGISTERED_TOOLS) {
      if (tool.decides !== "registry") continue;
      const flag = tool.who.flag;
      if (!flag) continue;
      const state = (role: string, offered: boolean) => ({ actor: { id: "p1", role }, context: [], utterance: "", [flag]: offered }) as never;
      expect(registeredRefusal(tool, state("adult", false), {})).toBe(tool.refusal);
      if (typeof tool.who.roles !== "string") expect(registeredRefusal(tool, state("child", true), {})).toBe(tool.refusal);
    }
    expect(registeredTool("no_such_tool")).toBeUndefined();
  });
});
