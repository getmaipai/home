// What the model is shown for the registered tools, pinned: moving a tool's declaration must not change a byte of its name, description or schema.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VIRTUAL_TOOL_REGISTRY } from "@/lib/projects/tool";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";

const IDS = ["self_knowledge", "uptime", "paperless", "voiceover", "change_voice", "make_inspired_voice", "write_prompt", "video.frame_to_picture", "read_item", "writing_format"];
const FIXTURE = join(import.meta.dir, "fixtures", "tool-specs.json");
const offered = { voiceoverAllowed: true, inspiredVoiceAllowed: true, writePromptAllowed: true, uptimeAllowed: true, paperlessAllowed: true, actor: { id: "p1", role: "adult" } };

function shown(): string {
  return JSON.stringify(IDS.map((id) => ({
    id,
    listed: VIRTUAL_TOOL_REGISTRY.find((tool) => tool.id === id)!.spec(),
    offer: VIRTUAL_TOOL_REGISTRY.find((tool) => tool.id === id)!.offer,
    order: VIRTUAL_TOOL_REGISTRY.findIndex((tool) => tool.id === id),
    withoutTurn: toolSpecFor(id),
    withTurn: toolSpecFor(id, "adult", offered as never),
    notOffered: toolSpecFor(id, "adult", { actor: offered.actor } as never),
  })), null, 1) + "\n";
}

describe("registered tool specs", () => {
  test("what the model sees is byte-identical", () => {
    if (process.env.UPDATE_TOOL_SPECS === "1") writeFileSync(FIXTURE, shown());
    expect(shown()).toBe(readFileSync(FIXTURE, "utf8"));
  });
});
