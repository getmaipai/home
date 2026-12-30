// What the model is shown for the registered tools, pinned: moving a tool's declaration must not change a byte of its name, description or schema.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VIRTUAL_TOOL_REGISTRY } from "@/lib/projects/tool";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";

const IDS = ["start_project", "self_knowledge", "read_item", "writing_format", "voiceover", "change_voice", "write_prompt", "video.frame_to_picture", "make_inspired_voice",
  "house", "uptime", "paperless", "mealie", "mail", "mail_lists", "calendar", "browser", "code", "photos", "media", "camera_events", "family_files", "places", "printer", "storage", "money",
  "assistant", "guided_step", "notes_search", "notes_read", "notes_list", "notes_create", "notes_append", "notes_capture", "notes_propose_edit"];
const FIXTURE = join(import.meta.dir, "fixtures", "tool-specs.json");
const actor = { id: "p1", role: "adult" };
const offered = { voiceoverAllowed: true, inspiredVoiceAllowed: true, writePromptAllowed: true, uptimeAllowed: true, paperlessAllowed: true, mealieAllowed: true,
  houseAllowed: true, houseContext: { visible: [], areas: [] }, codeAllowed: true, assistantAllowed: true, browserAllowed: true, mailAllowed: true, mailListsAllowed: true, calendarAllowed: true,
  householdAllowed: ["photos", "media", "camera_events", "family_files", "places", "printer", "storage", "money"], actor };

function shown(): string {
  return JSON.stringify(IDS.map((id) => {
    const listed = VIRTUAL_TOOL_REGISTRY.find((tool) => tool.id === id);
    return {
      id,
      ...(listed && listed.offer.mode !== "off" ? { listed: listed.spec(), offer: listed.offer } : {}),
      withoutTurn: toolSpecFor(id),
      withTurn: toolSpecFor(id, "adult", offered as never),
      notOffered: toolSpecFor(id, "adult", { actor } as never),
    };
  }), null, 1) + "\n";
}

describe("registered tool specs", () => {
  test("what the model sees is byte-identical", () => {
    if (process.env.UPDATE_TOOL_SPECS === "1") writeFileSync(FIXTURE, shown());
    expect(shown()).toBe(readFileSync(FIXTURE, "utf8"));
  });
});
