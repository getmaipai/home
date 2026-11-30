// FILM-SHEETS-02: the drawn character sheet: the template, the face picture in the words and as the input image, takes, and the pick. Every take passes the picture gates inside the take tool.
import { beforeEach, describe, expect, test } from "bun:test";
import sharp from "sharp";
import { storeFile } from "@/lib/attachments";
import { createMediaSubject } from "@/lib/mediaSubjects";
import { lookSheetState } from "@/lib/castLookKey";
import { buildSheetPrompt, listSheetTakes, makeSheetTakes, pickSheetTake, SHEET_TAKES_DEFAULT, type TakeTools } from "@/lib/characterSheet";
import { resetDb } from "./reset-db";
import { owner } from "./support/testAuth";
import type { PersonRow } from "@/types";

const solid = async (shade: number) => new Uint8Array(await sharp({ create: { width: 64, height: 36, channels: 3, background: { r: shade, g: 90, b: 30 } } }).png().toBuffer());
async function photo(actor: PersonRow, shade: number): Promise<string> {
  const stored = storeFile(actor, { conversationId: null, turnId: null, mediaType: "image/png", bytes: await solid(shade), provenance: "composer:upload", retention: "kept", name: `p${shade}.png` });
  if (!stored.ok) throw new Error(stored.error);
  return stored.value.id;
}
const seen: Array<{ prompt: string; face: boolean }> = [];
const tools: TakeTools = { makeTake: async ({ prompt, face }) => { seen.push({ prompt, face: !!face }); return { bytes: await solid(100 + seen.length), mediaType: "image/png" }; } };
beforeEach(() => { resetDb(); seen.length = 0; });

describe("the sheet prompt", () => {
  test("fills the template, keeps the face line, drops an empty design line", () => {
    const text = buildSheetPrompt({ name: "Rover", kindPhrase: "a friendly home robot", look: "round face, brown eyes", outfit: "a yellow raincoat", faceReference: true });
    expect(text).toContain("Character design sheet of Rover, a friendly home robot.");
    expect(text).toContain("Wearing a yellow raincoat, the same in every panel.");
    expect(text).toContain("Three panels in one wide image, left to right: full-body front view, three-quarter side view, full-body side profile.");
    expect(text).toContain("Keep the face exactly as in the attached reference picture.");
    expect(text).not.toContain("{");
    expect(text).not.toContain("—");
    expect(buildSheetPrompt({ name: "Rover", look: "x", faceReference: false })).not.toContain("attached reference picture");
  });
});

describe("takes and the pick", () => {
  test("four takes by default, each with the face in the words and as the input picture; none is the sheet until picked", async () => {
    const { row: sage } = await owner();
    const subject = createMediaSubject(sage, { name: "Rover", kind: "character", look: "a friendly home robot", referenceIds: [await photo(sage, 40)] });
    const made = await makeSheetTakes(sage, subject.id, { tools });
    expect(made.ok).toBe(true);
    expect(seen).toHaveLength(SHEET_TAKES_DEFAULT);
    expect(seen.every((s) => s.face && s.prompt.includes("Keep the face exactly as in the attached reference picture."))).toBe(true);
    expect(lookSheetState(subject.id).sheet_file_id).toBeNull();
    expect(listSheetTakes(subject.id)).toHaveLength(4);
  });
  test("with no picture the face line is left out and no input is sent", async () => {
    const { row: sage } = await owner();
    const subject = createMediaSubject(sage, { name: "Rover", kind: "character", look: "a robot" });
    await makeSheetTakes(sage, subject.id, { tools, takes: 1 });
    expect(seen[0]).toMatchObject({ face: false });
    expect(seen[0]!.prompt).not.toContain("attached reference picture");
  });
  test("picking a take makes it the sheet, replacing the old one, and clears the strip", async () => {
    const { row: sage } = await owner();
    const subject = createMediaSubject(sage, { name: "Rover", kind: "character", look: "a robot", referenceIds: [await photo(sage, 40)] });
    const made = await makeSheetTakes(sage, subject.id, { tools, takes: 2 });
    if (!made.ok) throw new Error(made.line);
    expect((await pickSheetTake(sage, subject.id, made.takes[1]!.file_id)).ok).toBe(true);
    expect(lookSheetState(subject.id)).toEqual({ sheet_file_id: made.takes[1]!.file_id, stale: false });
    expect(listSheetTakes(subject.id)).toHaveLength(1);
    const again = await makeSheetTakes(sage, subject.id, { tools, takes: 1 });
    if (!again.ok) throw new Error(again.line);
    await pickSheetTake(sage, subject.id, again.takes[0]!.file_id);
    expect(lookSheetState(subject.id).sheet_file_id).toBe(again.takes[0]!.file_id);
  });
  test("a gate refusal in the take tool comes back as its plain line and stores nothing", async () => {
    const { row: sage } = await owner();
    const subject = createMediaSubject(sage, { name: "Rover", kind: "character", look: "a robot", referenceIds: [await photo(sage, 40)] });
    const refusing: TakeTools = { makeTake: async () => { throw new Error("That picture was held back."); } };
    const r = await makeSheetTakes(sage, subject.id, { tools: refusing });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.line).toBe("That picture was held back.");
    expect(listSheetTakes(subject.id)).toHaveLength(0);
  });
});
