// FILM-SHEETS-02: the drawn character sheet for the film workflow. One sheet per cast member, three panels in one wide picture, made as takes the person picks the golden one of.
// It extends the one look capture (`castLook.ts`): the picked take is stored exactly like a captured sheet (a subject reference whose provenance note says role "sheet"), so
// `resolveCast` and `lookSheetState` read it unchanged. The member's face picture goes in BOTH the written prompt and as the input picture. Every take passes the age check and
// `gateFinished` inside the take tool, like any new picture; no age or person rules live here. An age variant is a second Element made from the first one's face picture.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { and, eq, isNull, like } from "drizzle-orm";
import { db } from "@/db";
import { attachments, mediaSubjects, people } from "@/db/schema";
import { attachmentFilePath, storeFile } from "@/lib/attachments";
import { nextHlc } from "@/lib/hlc";
import { resolveCast } from "@/lib/cast";
import { lookSourceKey, plainReferences, sheetNote, SHEET_PROVENANCE_PREFIX, type LookSheetNote } from "@/lib/castLookKey";
import { LOOK_OWNER_LINE } from "@/lib/castLook";
import type { PersonRow } from "@/types";

/** Four takes by default (the person picks the golden one). */
export const SHEET_TAKES_DEFAULT = 4;
export const SHEET_FAILED_LINE = "The sheet could not be made. Try again in a moment.";
export const TAKE_GONE_LINE = "That take is not available any more. Make the sheet again and pick one.";

export interface SheetFields { name: string; kindPhrase?: string; /** The member's locked description or look words (face, body, hair, surface). */ look: string; outfit?: string; designRequirement?: string; styleWords?: string; faceReference: boolean }
/** The one sheet prompt (plan 6.3). Empty blanks drop their line; the face line is written only when a face picture is attached as well. */
export function buildSheetPrompt(f: SheetFields): string {
  const lines = [
    `Character design sheet of ${f.name.trim()}, ${f.kindPhrase?.trim() || "a character"}.`,
    `${f.look.trim() || "As in the reference"}. Natural skin texture or surface detail, no plastic look.`,
    `Wearing ${f.outfit?.trim() || "plain everyday clothes"}, the same in every panel.`,
    f.designRequirement?.trim() || null,
    "Three panels in one wide image, left to right: full-body front view, three-quarter side view, full-body side profile.",
    "Neutral relaxed standing pose, arms down, looking straight ahead in the front panel.",
    "Plain light gray studio background, soft even light from the front, no shadows on the background, camera at chest height, no lens distortion.",
    f.faceReference ? `Keep the face exactly as in the attached reference picture. ${f.styleWords?.trim() || "Photorealistic."}` : (f.styleWords?.trim() || "Photorealistic."),
    "No text, no labels, no border.",
  ];
  return lines.filter((line): line is string => !!line).join("\n");
}

export interface TakeTools {
  /** One drawn sheet picture from the words, with the face picture as the input when there is one. The real tool runs the age check and `gateFinished`; a refusal is a thrown plain line. */
  makeTake(input: { prompt: string; face: { bytes: Uint8Array; mediaType: string } | null; adultOnly: boolean; actor: PersonRow }): Promise<{ bytes: Uint8Array; mediaType: string }>;
}
let toolsOverride: TakeTools | null = null;
export function __setTakeToolsForTests(t: TakeTools | null): void { toolsOverride = t; }
export const realTakeTools: TakeTools = {
  async makeTake({ prompt, face, adultOnly, actor }) {
    const stack = await import("@/lib/pictures/stack");
    let bytes: Uint8Array;
    if (face) {
      const form = new FormData();
      form.append("image", new File([new Uint8Array(face.bytes)], "face", { type: face.mediaType }));
      form.append("operation", "edit"); form.append("instruction", prompt); form.append("image_source", "uploaded"); form.append("timeout_ms", "1");
      if (adultOnly) form.append("audience", "adult");
      bytes = (await stack.waitPicture((await stack.submitEdit(form)).job)).bytes;
    } else {
      bytes = (await stack.waitPicture((await stack.submitGeneration({ prompt, size: "1024x576", n: 1, audience: adultOnly ? "adult" : "all-ages", timeout_ms: 1 })).job)).bytes;
    }
    const [{ checkImages }, { gateFinished }] = await Promise.all([import("@/lib/pictures/ageCheck"), import("@/lib/pictures/laneGate")]);
    const checks = await checkImages([bytes], "picture");
    const decision = await gateFinished({ actor, kind: "picture", jobId: `sheet-take:${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}`, adultOnly, checks, images: [bytes], prompt });
    if (decision.action === "withhold") throw new Error(decision.line);
    return { bytes, mediaType: "image/png" };
  },
};

const personById = (id: string): PersonRow | null => (db.select().from(people).where(and(eq(people.id, id), isNull(people.deletedAt))).get() as PersonRow | undefined) ?? null;
function readFile(id: string): { bytes: Uint8Array; mediaType: string } | null {
  const row = db.select().from(attachments).where(and(eq(attachments.id, id), isNull(attachments.deletedAt))).get();
  if (!row) return null;
  try { const bytes = new Uint8Array(readFileSync(attachmentFilePath(row.storagePath))); return bytes.byteLength === row.size ? { bytes, mediaType: row.mediaType } : null; } catch { return null; }
}

export type SheetSubjectResult = { ok: true; row: typeof mediaSubjects.$inferSelect; storer: PersonRow; name: string; kind: string; audience: "adult-only" | "all-ages" } | { ok: false; line: string };
/** The cast member behind a ref and who stores its pictures (the same owner rule as `captureLook`). */
export async function loadSheetSubject(actor: PersonRow, ref: string): Promise<SheetSubjectResult> {
  const resolved = await resolveCast(actor, [ref]);
  const member = resolved.members[0];
  if (!member) return { ok: false, line: resolved.refused[0]?.line ?? `"${ref}" is not in your cast list. Pick someone from the list and try again.` };
  const row = db.select().from(mediaSubjects).where(eq(mediaSubjects.id, member.subject_id)).get();
  if (!row) return { ok: false, line: `${member.name} could not be set up as cast. Try again in a moment.` };
  if (member.kind !== "member" && row.ownerPersonId !== actor.id) return { ok: false, line: LOOK_OWNER_LINE };
  const storer = member.kind === "member" ? actor : personById(row.ownerPersonId);
  if (!storer) return { ok: false, line: LOOK_OWNER_LINE };
  return { ok: true, row, storer, name: member.name, kind: row.kind, audience: member.audience };
}

const noteJson = (note: LookSheetNote) => `${SHEET_PROVENANCE_PREFIX}${JSON.stringify(note)}`;
export type TakesResult = { ok: true; takes: Array<{ file_id: string; take: number }> } | { ok: false; line: string };
/** Draw takes of one character's sheet from its face picture. The person picks the golden take with `pickSheetTake`. */
export async function makeSheetTakes(actor: PersonRow, ref: string, options: { takes?: number; designRequirement?: string; styleWords?: string; outfit?: string; tools?: TakeTools } = {}): Promise<TakesResult> {
  const loaded = await loadSheetSubject(actor, ref);
  if (!loaded.ok) return loaded;
  const { row, storer, name } = loaded;
  const faceId = plainReferences(JSON.parse(row.referenceIds) as string[])[0]?.id ?? null;
  const face = faceId ? readFile(faceId) : null;
  const prompt = buildSheetPrompt({ name, look: row.lockedDescription || row.look, outfit: options.outfit, designRequirement: options.designRequirement, styleWords: options.styleWords, faceReference: !!face });
  const count = Math.max(1, Math.min(8, Math.floor(options.takes ?? SHEET_TAKES_DEFAULT)));
  const maker = options.tools ?? toolsOverride ?? realTakeTools;
  const adultOnly = loaded.audience === "adult-only";
  const takes: Array<{ file_id: string; take: number }> = [];
  for (let n = 1; n <= count; n += 1) {
    let made: { bytes: Uint8Array; mediaType: string };
    try { made = await maker.makeTake({ prompt, face: face ? { bytes: face.bytes, mediaType: face.mediaType } : null, adultOnly, actor: storer }); }
    catch (error) { if (takes.length) break; return { ok: false, line: error instanceof Error && error.message ? error.message : SHEET_FAILED_LINE }; }
    const note: LookSheetNote = { role: "sheet", audience: adultOnly ? "adult-only" : "all-ages", key: lookSourceKey(row.id) ?? undefined, maker: "characterSheet", state: "take", take: n, prompt, face_ref_id: faceId, subject_id: row.id };
    const stored = storeFile(storer, { conversationId: null, turnId: null, mediaType: made.mediaType, bytes: made.bytes, provenance: noteJson(note), retention: "kept", name: `${name} sheet take ${n}` });
    if (!stored.ok) { if (takes.length) break; return { ok: false, line: SHEET_FAILED_LINE }; }
    takes.push({ file_id: stored.value.id, take: n });
  }
  return { ok: true, takes };
}

/** The drawn takes of a subject waiting for a pick. They are not in the subject's references until one is picked. */
export function listSheetTakes(subjectId: string): Array<{ file_id: string; take: number }> {
  return db.select().from(attachments).where(and(isNull(attachments.deletedAt), like(attachments.provenance, `${SHEET_PROVENANCE_PREFIX}%"state":"take"%`))).all().flatMap((file) => {
    const note = sheetNote(file.provenance);
    return note && note.state === "take" && note.subject_id === subjectId ? [{ file_id: file.id, take: note.take ?? 0 }] : [];
  }).sort((a, b) => a.take - b.take);
}

/** The golden take becomes the member's one sheet, replacing the old one; the other takes are left in the Library, unreferenced. */
export async function pickSheetTake(actor: PersonRow, ref: string, fileId: string): Promise<{ ok: true } | { ok: false; line: string }> {
  const loaded = await loadSheetSubject(actor, ref);
  if (!loaded.ok) return loaded;
  const file = db.select().from(attachments).where(and(eq(attachments.id, fileId), isNull(attachments.deletedAt))).get();
  const note = file ? sheetNote(file.provenance) : null;
  if (!file || !note || note.state !== "take" || note.subject_id !== loaded.row.id) return { ok: false, line: TAKE_GONE_LINE };
  const latest = db.select().from(mediaSubjects).where(eq(mediaSubjects.id, loaded.row.id)).get()!;
  const kept = (JSON.parse(latest.referenceIds) as string[]).filter((id) => { const f = db.select({ provenance: attachments.provenance }).from(attachments).where(eq(attachments.id, id)).get(); return !(f && sheetNote(f.provenance)); });
  db.update(attachments).set({ provenance: noteJson({ ...note, state: "ready" }) }).where(eq(attachments.id, fileId)).run();
  db.update(mediaSubjects).set({ referenceIds: JSON.stringify([...kept, fileId]), updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(mediaSubjects.id, loaded.row.id)).run();
  return { ok: true };
}
