// Voice cloning (2026-09-04, the follow-up to voice.hf_token): a
// household member uploads a real audio sample of a voice, and it
// becomes selectable as `tts.voice_id` the same way a preset or
// community-catalog voice is. No `pocket-tts export-voice` subprocess
// for v1 - Pocket TTS's own model-level `@lru_cache` on
// `_cached_get_state_for_audio_prompt` already caches the computed
// audio-conditioning state per URL after first use, so storing the file
// and serving it at a stable local URL is sufficient; precomputing is a
// later optimization (faster reload), not a correctness requirement.
import { writeFileSync, unlinkSync, existsSync, readFileSync, renameSync } from "node:fs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { clonedVoices, people } from "@/db/schema";
import { clonedVoicesDir, ensureDataDir } from "@/lib/paths";
import { newClonedVoiceId } from "@/lib/id";
import { selfBaseUrl } from "@/lib/selfUrl";
import { isRemoteStackSelected } from "@/lib/stackEngine";
import { isOwnerOrAdmin, mayUseClipVoices } from "@/lib/access";
import { clearMatchingValues } from "@/lib/settings";
import { companionVoiceSettingsKeys } from "@/settings/companionVoiceKeys";
import type { PersonRow } from "@/types";
import type { ClonedVoiceInfo } from "@/wire";
import type { StackVoice } from "@/lib/stack/types";
import { appendLogLine } from "@/lib/log";
import { isInspiredLevel, makeInspiredReference, PREVIEW_SECONDS, type InspiredLevel } from "@/lib/voiceShift";
import { transcribeClonedVoiceOnce } from "@/lib/clonedVoiceTranscript";
import { ensureWhisperSample } from "@/lib/whisperSample";
import { householdKeyBytes } from "@/lib/secrets";
import type { Result } from "@/lib/result";
import { assertClassFolder, makeDir } from "@/lib/classFolders";

export type ClonedVoiceOpResult<T> = Result<T, 400 | 403 | 404>;

// A person's actual voice, so kept smaller than a generic upload cap
// would need to be - a few minutes of audio is already far more than
// Pocket TTS's own conditioning step uses, and this bounds a household's
// disk use (still-unbacked-up, lib/paths.ts's own note) and the time a
// browser upload takes on the LAN.
export const MAX_BYTES = 20 * 1024 * 1024;

// Only formats a browser can realistically produce (a file picker's
// "any audio file" or a recorder's own output) - not an exhaustive list
// of everything Pocket TTS's underlying decoder could read, but everything
// unrecognized is rejected rather than guessed at.
const EXTENSION_BY_MIME: Record<string, string> = {
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
};

const NEW_VOICE_EXTENSIONS = new Set(["wav", "mp3", "flac"]);

function toInfo(row: typeof clonedVoices.$inferSelect, creatorName: string): ClonedVoiceInfo {
  return {
    id: row.id,
    label: row.label,
    creatorId: row.creatorId,
    creatorName,
    bytes: row.bytes,
    createdAt: row.createdAt,
    ...(row.temperature !== null ? { temperature: row.temperature } : {}),
    ...(row.pitchSemitones !== null ? { pitchSemitones: row.pitchSemitones } : {}),
    ...(row.kind === "inspired" && isInspiredLevel(row.inspiredLevel) ? { kind: "inspired" as const, inspiredLevel: row.inspiredLevel, ...(row.inspiredBaseId ? { inspiredBaseId: row.inspiredBaseId } : {}) } : {}),
  };
}

// VOICES-03: the HouseholdVoice record's own ranges.
const MAX_LABEL_LENGTH = 60;
const TEMPERATURE_RANGE = { min: 0.1, max: 2.0 };
const PITCH_RANGE = { min: -12, max: 12 };
const inRange = (value: number, range: { min: number; max: number }) => Number.isFinite(value) && value >= range.min && value <= range.max;

export interface HouseholdVoiceOptions {
  /** Sampling temperature, 0.1 to 2.0; null or absent means the engine default. */
  temperature?: number | null;
  /** Pitch offset in semitones, -12 to 12, formants kept; null or absent means no shift. */
  pitchSemitones?: number | null;
}

/** Household-wide, like the community catalog: anyone can select any voice. */
export function listClonedVoices(): ClonedVoiceInfo[] {
  const rows = db
    .select({ voice: clonedVoices, creatorName: people.displayName })
    .from(clonedVoices)
    .leftJoin(people, eq(clonedVoices.creatorId, people.id))
    .all();
  return rows.map((r) => ({ ...toInfo(r.voice, r.creatorName ?? "Someone"), ...(existsSync(conversionModelPath(r.voice.id)) ? { hasConversion: true } : {}) }));
}

export const conversionModelPath = (id: string) => join(clonedVoicesDir, `${id}.pth`);
export const conversionIndexPath = (id: string) => join(clonedVoicesDir, `${id}.index`);
export function saveVoiceConversion(actor: PersonRow, id: string, model: Uint8Array, index?: Uint8Array): ClonedVoiceOpResult<true> {
  assertClassFolder(clonedVoicesDir);
  const row = db.select().from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  if (!row) return { ok: false, status: 404, error: "cloned voice not found" };
  if (row.creatorId !== actor.id && !isOwnerOrAdmin(actor)) return { ok: false, status: 403, error: "Only the person who made this voice, or an owner or admin, can edit it." };
  const modelPath = conversionModelPath(id), indexPath = conversionIndexPath(id);
  const modelTemp = `${modelPath}.tmp`, indexTemp = `${indexPath}.tmp`;
  try {
    writeFileSync(modelTemp, model, { mode: 0o600 });
    if (index?.byteLength) writeFileSync(indexTemp, index, { mode: 0o600 });
    renameSync(modelTemp, modelPath);
    if (index?.byteLength) renameSync(indexTemp, indexPath); else if (existsSync(indexPath)) unlinkSync(indexPath);
  } finally {
    for (const path of [modelTemp, indexTemp]) if (existsSync(path)) unlinkSync(path);
  }
  return { ok: true, value: true };
}
export function deleteVoiceConversion(actor: PersonRow, id: string): ClonedVoiceOpResult<true> {
  const row = db.select().from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  if (!row) return { ok: false, status: 404, error: "cloned voice not found" };
  if (row.creatorId !== actor.id && !isOwnerOrAdmin(actor)) return { ok: false, status: 403, error: "Only the person who made this voice, or an owner or admin, can edit it." };
  for (const path of [conversionModelPath(id), conversionIndexPath(id)]) if (existsSync(path)) unlinkSync(path);
  return { ok: true, value: true };
}
export function getVoiceConversionFile(id: string, kind: "model" | "index"): string | null {
  const row = db.select().from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  const path = kind === "model" ? conversionModelPath(id) : conversionIndexPath(id);
  return row && existsSync(path) ? path : null;
}

export function saveClonedVoice(
  creator: PersonRow,
  label: string,
  bytes: Uint8Array,
  mimeType: string,
  options: HouseholdVoiceOptions = {},
  inspired: InspiredLevel | null = null,
  inspiredBaseId: string | null = null,
): ClonedVoiceOpResult<ClonedVoiceInfo> {
  // AUDIO-PARITY-01 V4 (owner-approved 2026-11-05): every member makes a voice; a guest does not (SAFETY.md).
  if (!mayUseClipVoices(creator)) return { ok: false, status: 403, error: "A guest cannot make a voice. Ask the person who manages Home to add you as a member first." };
  const trimmedLabel = label.trim();
  if (!trimmedLabel) return { ok: false, status: 400, error: "label is required" };
  if (trimmedLabel.length > MAX_LABEL_LENGTH) return { ok: false, status: 400, error: `The name can be ${MAX_LABEL_LENGTH} characters or fewer.` };
  if (bytes.byteLength === 0) return { ok: false, status: 400, error: "the uploaded file is empty" };
  if (bytes.byteLength > MAX_BYTES) {
    return { ok: false, status: 400, error: `file must be ${MAX_BYTES / (1024 * 1024)}MB or smaller` };
  }
  const extension = EXTENSION_BY_MIME[mimeType];
  // The voice engine on this computer decodes WAV, MP3 and FLAC only (it has no ffmpeg); older rows in other formats stay usable.
  if (!extension || !NEW_VOICE_EXTENSIONS.has(extension)) return { ok: false, status: 400, error: "Use a WAV, MP3 or FLAC recording. Save it in one of those formats and choose it again." };
  const temperature = options.temperature ?? null;
  const pitchSemitones = options.pitchSemitones ?? null;
  // Rule 8: liveliness and pitch are owner and admin controls; a minor's or a member's voice always uses the engine's defaults.
  if (!isOwnerOrAdmin(creator) && (temperature !== null || pitchSemitones !== null)) return { ok: false, status: 400, error: "Liveliness and pitch can only be set by the person who manages Home. Make the voice without them." };
  if (temperature !== null && !inRange(temperature, TEMPERATURE_RANGE)) return { ok: false, status: 400, error: "The sampling temperature must be a number from 0.1 to 2.0." };
  if (pitchSemitones !== null && !inRange(pitchSemitones, PITCH_RANGE)) return { ok: false, status: 400, error: "The pitch offset must be a number from -12 to 12 semitones." };

  makeDir(clonedVoicesDir, { recursive: true, mode: 0o700 });
  const id = newClonedVoiceId();
  const fileName = `${id}.${extension}`;
  const filePath = join(clonedVoicesDir, fileName);
  writeFileSync(filePath, bytes, { mode: 0o600 });

  const row = {
    id,
    creatorId: creator.id,
    label: trimmedLabel,
    fileName,
    mimeType,
    bytes: bytes.byteLength,
    createdAt: new Date().toISOString(),
    temperature,
    pitchSemitones,
    transcript: null,
    kind: inspired ? "inspired" : null,
    inspiredLevel: inspired,
    inspiredBaseId: inspired ? inspiredBaseId : null,
  };
  try {
    db.insert(clonedVoices).values(row).run();
  } catch (err) {
    // The file and the row are two independent writes with no shared
    // transaction (a DB insert can't roll back a filesystem write) - a
    // code review (2026-09-04) found a failed insert left the file
    // behind with no row to ever reference or clean it up again. Best
    // effort: if this cleanup itself fails, the original DB error is
    // still the one that matters to the caller.
    try {
      unlinkSync(filePath);
    } catch {
      // already gone, or a real filesystem problem the caller can't fix
      // by retrying - not worth masking the real (DB) error below with.
    }
    throw err;
  }
  // One audit line: the role of the maker and the settings; never a person id or name, a voice id, the voice's name or the clip (rule 6a).
  appendLogLine(`voice.created role=${creator.role} temperature=${temperature ?? "default"} pitch=${pitchSemitones ?? 0}${inspired ? ` kind=inspired level=${inspired}${inspiredBaseId ? " blended=yes" : ""}` : ""}`);
  void transcribeClonedVoiceOnce(id, bytes, mimeType).then((transcript) => (transcript ? ensureWhisperSample(id) : false)).catch(() => {});
  return { ok: true, value: toInfo(row, creator.displayName) };
}

const LEVEL_PROMPT = "Choose how the new voice should differ: Much lower, Lower, Different or Very different.";

/** Checks shared by saving and previewing an Inspired voice: who may, the level, the clip's type and size, and the optional voice to blend with. */
function inspiredInputs(creator: PersonRow, bytes: Uint8Array, mimeType: string, level: unknown, baseVoiceId: string | null | undefined): ClonedVoiceOpResult<{ level: InspiredLevel; extension: string; base: { bytes: Uint8Array; extension: string } | null }> {
  if (!mayUseClipVoices(creator)) return { ok: false, status: 403, error: "A guest cannot make a voice. Ask the person who manages Home to add you as a member first." };
  if (!isInspiredLevel(level)) return { ok: false, status: 400, error: LEVEL_PROMPT };
  const extension = EXTENSION_BY_MIME[mimeType];
  if (!extension || !NEW_VOICE_EXTENSIONS.has(extension)) return { ok: false, status: 400, error: "Use a WAV, MP3 or FLAC recording. Save it in one of those formats and choose it again." };
  if (bytes.byteLength === 0) return { ok: false, status: 400, error: "the uploaded file is empty" };
  if (bytes.byteLength > MAX_BYTES) return { ok: false, status: 400, error: `file must be ${MAX_BYTES / (1024 * 1024)}MB or smaller` };
  let base: { bytes: Uint8Array; extension: string } | null = null;
  if (baseVoiceId) {
    const clip = readClonedVoiceClip(baseVoiceId);
    if (!clip) return { ok: false, status: 404, error: "The voice to blend with was not found. Choose another voice or leave it empty." };
    base = { bytes: clip.bytes, extension: EXTENSION_BY_MIME[clip.mimeType] ?? "wav" };
  }
  return { ok: true, value: { level, extension, base } };
}

const UNREADABLE = (extension: string) => extension === "wav" ? "Home could not read this recording. Try a different WAV file." : "Home cannot open this kind of recording on this computer. Save it as a WAV file and choose it again.";

/** AUDIO-PARITY-01 V5, "Inspired voice": a new voice based on an uploaded clip, not a copy. The clip is moved in pitch and formants
 * (2 or 4 semitones up for "Different" and "Very different", 2 or 4 down for "Lower" and "Much lower") and kept as the reference of an
 * ordinary household voice, whose record says it is inspired and by how much. With a base voice (VOICE-INSPIRED-02) the moved clip is
 * blended with that voice's clip and the record keeps both sources. Same rules as making a voice: every member but a guest, same clip
 * limits, no tuning controls. */
export async function saveInspiredVoice(creator: PersonRow, label: string, bytes: Uint8Array, mimeType: string, level: unknown, baseVoiceId?: string | null): Promise<ClonedVoiceOpResult<ClonedVoiceInfo>> {
  const checked = inspiredInputs(creator, bytes, mimeType, level, baseVoiceId);
  if (!checked.ok) return checked;
  const shifted = await makeInspiredReference(bytes, checked.value.extension, checked.value.level, checked.value.base);
  if (!shifted) return { ok: false, status: 400, error: UNREADABLE(checked.value.extension) };
  return saveClonedVoice(creator, label, shifted, "audio/wav", {}, checked.value.level, baseVoiceId || null);
}

/** VOICE-INSPIRED-02: a short sample (the first few seconds) of what a level would make. Saves nothing; same access and clip checks as saving. */
export async function previewInspiredVoice(creator: PersonRow, bytes: Uint8Array, mimeType: string, level: unknown, baseVoiceId?: string | null): Promise<ClonedVoiceOpResult<Uint8Array>> {
  const checked = inspiredInputs(creator, bytes, mimeType, level, baseVoiceId);
  if (!checked.ok) return checked;
  const sample = await makeInspiredReference(bytes, checked.value.extension, checked.value.level, checked.value.base, PREVIEW_SECONDS);
  if (!sample) return { ok: false, status: 400, error: UNREADABLE(checked.value.extension) };
  return { ok: true, value: sample };
}

const MAX_RENAME_LENGTH = 40;

/** Renames a voice made at home. Owner or admin only; changes the label and nothing else (not the id, the clip, or anyone's choice). */
export function renameClonedVoice(actor: PersonRow, id: string, label: string): ClonedVoiceOpResult<ClonedVoiceInfo> {
  if (!isOwnerOrAdmin(actor)) return { ok: false, status: 403, error: "Only an owner or an admin can rename a voice." };
  const trimmed = label.trim();
  if (!trimmed) return { ok: false, status: 400, error: "Type a name for the voice." };
  if (trimmed.length > MAX_RENAME_LENGTH) return { ok: false, status: 400, error: `The name can be ${MAX_RENAME_LENGTH} characters or fewer.` };
  const row = db.select().from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  if (!row) return { ok: false, status: 404, error: "cloned voice not found" };
  db.update(clonedVoices).set({ label: trimmed }).where(eq(clonedVoices.id, id)).run();
  appendLogLine(`voice.renamed role=${actor.role}`);
  const creator = db.select({ name: people.displayName }).from(people).where(eq(people.id, row.creatorId)).get();
  return { ok: true, value: toInfo({ ...row, label: trimmed }, creator?.name ?? "Someone") };
}

/** VOICE-EDIT-01: changes a voice in place. The id stays, so everyone and every robot or synth using it keeps it. `clip` (a WAV) replaces the
 * recording and the old whisper sample is dropped so it is made again from the new one; temperature and pitch are owner and admin only, as at
 * creation. Creator or owner/admin. Returns the old files so a caller whose check fails can put them back with `restoreClonedVoice`. */
export function updateClonedVoice(actor: PersonRow, id: string, change: { clip?: Uint8Array; temperature?: number | null; pitchSemitones?: number | null }): ClonedVoiceOpResult<{ info: ClonedVoiceInfo; undo: () => void }> {
  assertClassFolder(clonedVoicesDir);
  const row = db.select().from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  if (!row) return { ok: false, status: 404, error: "cloned voice not found" };
  if (row.creatorId !== actor.id && !isOwnerOrAdmin(actor)) return { ok: false, status: 403, error: "Only the person who made this voice, or an owner or admin, can edit it." };
  const tuning = change.temperature !== undefined || change.pitchSemitones !== undefined;
  if (tuning && !isOwnerOrAdmin(actor)) return { ok: false, status: 400, error: "Liveliness and pitch can only be set by the person who manages Home." };
  if (change.temperature != null && !inRange(change.temperature, TEMPERATURE_RANGE)) return { ok: false, status: 400, error: "The sampling temperature must be a number from 0.1 to 2.0." };
  if (change.pitchSemitones != null && !inRange(change.pitchSemitones, PITCH_RANGE)) return { ok: false, status: 400, error: "The pitch offset must be a number from -12 to 12 semitones." };
  if (change.clip && change.clip.byteLength > MAX_BYTES) return { ok: false, status: 400, error: `file must be ${MAX_BYTES / (1024 * 1024)}MB or smaller` };
  const oldPath = join(clonedVoicesDir, row.fileName);
  const oldBytes = existsSync(oldPath) ? new Uint8Array(readFileSync(oldPath)) : null;
  const oldWhisper = existsSync(whisperSamplePath(id)) ? new Uint8Array(readFileSync(whisperSamplePath(id))) : null;
  const newName = `${id}.wav`;
  const set: Partial<typeof clonedVoices.$inferInsert> = {};
  if (change.temperature !== undefined) set.temperature = change.temperature;
  if (change.pitchSemitones !== undefined) set.pitchSemitones = change.pitchSemitones;
  if (change.clip) {
    writeFileSync(join(clonedVoicesDir, newName), change.clip, { mode: 0o600 });
    if (newName !== row.fileName && existsSync(oldPath)) unlinkSync(oldPath);
    if (existsSync(whisperSamplePath(id))) unlinkSync(whisperSamplePath(id));
    Object.assign(set, { fileName: newName, mimeType: "audio/wav", bytes: change.clip.byteLength, transcript: null });
  }
  if (Object.keys(set).length > 0) db.update(clonedVoices).set(set).where(eq(clonedVoices.id, id)).run();
  appendLogLine(`voice.edited role=${actor.role} recording=${change.clip ? "replaced" : "kept"} tuning=${tuning ? "changed" : "kept"}`);
  if (change.clip) void transcribeClonedVoiceOnce(id, change.clip, "audio/wav").then((transcript) => (transcript ? ensureWhisperSample(id) : false)).catch(() => {});
  const creator = db.select({ name: people.displayName }).from(people).where(eq(people.id, row.creatorId)).get();
  const undo = () => {
    if (oldBytes) writeFileSync(oldPath, oldBytes, { mode: 0o600 });
    if (oldWhisper) writeFileSync(whisperSamplePath(id), oldWhisper, { mode: 0o600 });
    if (newName !== row.fileName && existsSync(join(clonedVoicesDir, newName))) unlinkSync(join(clonedVoicesDir, newName));
    db.update(clonedVoices).set({ fileName: row.fileName, mimeType: row.mimeType, bytes: row.bytes, transcript: row.transcript, temperature: row.temperature, pitchSemitones: row.pitchSemitones }).where(eq(clonedVoices.id, id)).run();
  };
  return { ok: true, value: { info: toInfo({ ...row, ...set } as typeof row, creator?.name ?? "Someone"), undo } };
}

/** Creator or owner/admin may remove a household recording. */
export function deleteClonedVoice(actor: PersonRow, id: string): ClonedVoiceOpResult<true> {
  assertClassFolder(clonedVoicesDir);
  const row = db.select().from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  if (!row) return { ok: false, status: 404, error: "cloned voice not found" };
  if (row.creatorId !== actor.id && !isOwnerOrAdmin(actor)) {
    return { ok: false, status: 403, error: "only the person who uploaded this voice, or an owner/admin, can delete it" };
  }
  // DB row first, filesystem second: a code review (2026-09-04) found
  // the original order meant a locked/permission-denied file (EPERM,
  // EBUSY - anything other than "already gone") threw BEFORE the row was
  // removed, so a delete that appeared to fail outright still left the
  // voice fully listed and selectable. This order means the worst case
  // of a stuck file is a harmless orphan on disk (this directory already
  // isn't backed up - lib/paths.ts's own note), never a voice that can't
  // be removed from the household's list.
  db.delete(clonedVoices).where(eq(clonedVoices.id, id)).run();
  // Found live (2026-09-04): deleting a voice someone currently has
  // selected left their `tts.voice_id` pointing at a URL that now
  // 404s - the Stack's own speech call would fail with no obvious cause.
  // Matches by the id's own path segment, not the full stored URL: a
  // code review caught that comparing the whole `clonedVoiceUrl(id)`
  // string would silently stop matching if the hub were ever restarted
  // on a different PORT between when a person selected this voice and
  // when it was deleted - the id itself never changes, so anchoring the
  // match to it (not the host/port it happened to resolve through) is
  // real going forward, not just checked once.
  clearMatchingValues("tts.voice_id", `/cloned/${id}/file`);
  // The plain-token form (a person's tts.voice_id, a robot's robot.voice.id) holds the bare id.
  clearMatchingValues("tts.voice_id", id);
  clearMatchingValues("robot.voice.id", id);
  clearMatchingValues("tts.home_voice", id);
  for (const key of companionVoiceSettingsKeys()) clearMatchingValues(key.key, id);
  appendLogLine(`voice.deleted role=${actor.role}`);
  const filePath = join(clonedVoicesDir, row.fileName);
  try {
    if (existsSync(whisperSamplePath(id))) unlinkSync(whisperSamplePath(id));
    if (existsSync(angerSamplePath(id))) unlinkSync(angerSamplePath(id));
    if (existsSync(filePath)) unlinkSync(filePath);
    for (const path of [conversionModelPath(id), conversionIndexPath(id)]) if (existsSync(path)) unlinkSync(path);
  } catch {
    // Same "harmless orphan, not a stuck delete" reasoning as the
    // reordering above - the voice is already gone from the household's
    // list and from anyone's tts.voice_id by this point regardless.
  }
  return { ok: true, value: true };
}

/** WHISPER-01: where a voice's whisper sample lives. It is made once from the voice's own clip (lib/whisperSample.ts) and is derived data: no row, so deleting the voice removes it and a lost file is made again. */
export function whisperSamplePath(id: string): string {
  return join(clonedVoicesDir, `${id}.whisper.wav`);
}

/** VOICE-STYLES-01: where a voice's angry sample lives (a recording the person made; stored with the voice, removed with it). */
export function angerSamplePath(id: string): string {
  return join(clonedVoicesDir, `${id}.anger.wav`);
}

/** Saves a person's own whisper or angry recording for a voice. A real whisper replaces the one the engine would have made. */
export function saveStyleSample(id: string, style: "whisper" | "anger", wav: Uint8Array): void {
  assertClassFolder(clonedVoicesDir);
  writeFileSync(style === "whisper" ? whisperSamplePath(id) : angerSamplePath(id), wav, { mode: 0o600 });
  appendLogLine(`voice.style_sample style=${style} source=recording`);
}

/** The whisper form of a household voice: the same voice settings, with the address of its whisper sample, or null when it has none yet. */
export function whisperVoiceSpeech(stored: unknown): { voiceUrl: string; temperature?: number; pitchSemitones?: number } | null {
  const found = householdVoiceSpeech(stored);
  const id = found ? /\/cloned\/(voice-[a-z0-9]{6,})\/file/.exec(found.voiceUrl)?.[1] : undefined;
  if (!found || !id || !existsSync(whisperSamplePath(id))) return null;
  // The whisper sample is a different recording, so the main clip's words do not belong to it: no `voiceText`.
  const { voiceText: _words, ...speech } = found;
  return { ...speech, voiceUrl: `${speech.voiceUrl}&w=1` };
}

/** The whisper form of the engine's built-in voice (and of any voice that is not a home voice), or null while its sample is not made yet. */
export function whisperDefaultVoiceSpeech(): { voiceUrl: string } | null {
  if (!existsSync(whisperSamplePath("default"))) return null;
  return { voiceUrl: `${clonedVoiceUrl("default")}&w=1` };
}

/** For routes/voice.ts's unauthenticated file-serving route only: looks
 * the id up against the real table rather than trusting anything about
 * the URL itself, so a request for an id that was never issued (or was
 * deleted) 404s instead of resolving to an arbitrary path on disk. Also
 * checks the file is actually still there (a code review, 2026-09-04,
 * found this didn't - unlike deleteClonedVoice()'s own existsSync guard
 * a few lines below in the same file - so a row surviving a crash
 * between writeFileSync and the DB insert, or the file being removed by
 * hand, would pass a nonexistent path straight to the route's
 * `Bun.file()` instead of the clean 404 a missing voice should always
 * produce). */
export function getClonedVoiceFile(id: string): { path: string; mimeType: string } | null {
  assertClassFolder(clonedVoicesDir);
  const row = db.select().from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  if (!row) return null;
  const path = join(clonedVoicesDir, row.fileName);
  if (!existsSync(path)) return null;
  return { path, mimeType: row.mimeType };
}

/** Read the reference bytes for an existing household voice without making a second clip copy on disk. */
export function readClonedVoiceClip(id: string): { bytes: Uint8Array; mimeType: string; label: string; transcript: string | null } | null {
  assertClassFolder(clonedVoicesDir);
  const row = db.select().from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  if (!row) return null;
  const path = join(clonedVoicesDir, row.fileName);
  if (!existsSync(path)) return null;
  return { bytes: new Uint8Array(readFileSync(path)), mimeType: row.mimeType, label: row.label, transcript: row.transcript };
}

export function clonedVoiceExists(id: string): boolean {
  return db.select({ id: clonedVoices.id }).from(clonedVoices).where(eq(clonedVoices.id, id)).get() !== undefined;
}

/** The real value `tts.voice_id` gets set to on select - a plain http URL
 * back at this same process, which is exactly what Pocket TTS's own
 * `/tts` route already accepts for `voice_url` (spec/voice/ts/client.ts),
 * no new scheme or translation needed. */
export function clonedVoiceUrl(id: string): string {
  const baseUrl = isRemoteStackSelected() ? "http://127.0.0.1:8772" : selfBaseUrl();
  const expiry = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
  return `${baseUrl}/api/voice/cloned/${id}/file?t=${expiry}.${clonedVoiceToken(id, expiry)}`;
}

export function isClonedVoiceTokenValid(id: string, token: string | undefined): boolean {
  if (!token || !/^\d+\.[a-f0-9]{64}$/.test(token)) return false;
  const [rawExpiry, supplied] = token.split(".");
  const expiry = Number(rawExpiry);
  if (!Number.isSafeInteger(expiry) || expiry <= Math.floor(Date.now() / 1000)) return false;
  const expected = clonedVoiceToken(id, expiry);
  const suppliedBytes = Buffer.from(supplied!, "hex");
  const expectedBytes = Buffer.from(expected, "hex");
  return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
}

function clonedVoiceToken(id: string, expiry: number): string {
  const signingKey = createHmac("sha256", householdKeyBytes()).update("maipai-cloned-voice-url-v1").digest();
  return createHmac("sha256", signingKey).update(`${id}:${expiry}`).digest("hex");
}

const VOICE_TOKEN = /^voice-[a-z0-9]{6,}$/;
const VOICE_ADDRESS = /\/cloned\/(voice-[a-z0-9]{6,})\/file/;

/** What a saved voice choice (`tts.voice_id`, `robot.voice.id`) means when it names a voice made at home: the clip's address and the
 * voice's own temperature and pitch. Both the plain token and the older address form are understood; null for anything else. */
export function householdVoiceSpeech(stored: unknown): { voiceUrl: string; conversionUrl?: string; conversionIndexUrl?: string; temperature?: number; pitchSemitones?: number; voiceText?: string } | null {
  if (typeof stored !== "string") return null;
  const id = VOICE_TOKEN.test(stored) ? stored : VOICE_ADDRESS.exec(stored)?.[1];
  if (!id) return null;
  const row = db.select().from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  if (!row) return null;
  return {
    voiceUrl: clonedVoiceUrl(id),
    ...(existsSync(conversionModelPath(id)) ? { conversionUrl: clonedConversionUrl(id, "model") } : {}),
    ...(existsSync(conversionIndexPath(id)) ? { conversionIndexUrl: clonedConversionUrl(id, "index") } : {}),
    ...(row.temperature !== null ? { temperature: row.temperature } : {}),
    ...(row.pitchSemitones !== null ? { pitchSemitones: row.pitchSemitones } : {}),
    // VOICE-VOXCPM2-01: the words spoken in the clip (the stored transcript), sent as `voice_text`; absent means the engine reads the clip itself.
    ...(row.transcript?.trim() ? { voiceText: row.transcript.trim().slice(0, 2000) } : {}),
  };
}

export function clonedConversionUrl(id: string, kind: "model" | "index"): string {
  const baseUrl = isRemoteStackSelected() ? "http://127.0.0.1:8772" : selfBaseUrl();
  const expiry = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
  const purpose = kind === "model" ? "model" : "index";
  return `${baseUrl}/api/voice/cloned/${id}/conversion/${purpose}?t=${expiry}.${conversionToken(id, purpose, expiry)}`;
}
export function isConversionTokenValid(id: string, kind: "model" | "index", token: string | undefined): boolean {
  if (!token || !/^\d+\.[a-f0-9]{64}$/.test(token)) return false;
  const [raw, supplied] = token.split("."); const expiry = Number(raw);
  if (!Number.isSafeInteger(expiry) || expiry <= Math.floor(Date.now() / 1000)) return false;
  const expected = Buffer.from(conversionToken(id, kind, expiry), "hex"); const bytes = Buffer.from(supplied!, "hex");
  return bytes.length === expected.length && timingSafeEqual(bytes, expected);
}
function conversionToken(id: string, kind: string, expiry: number): string {
  const key = createHmac("sha256", householdKeyBytes()).update("maipai-conversion-url-v1").digest();
  return createHmac("sha256", key).update(`${kind}:${id}:${expiry}`).digest("hex");
}

/** Lazy backfill: a voice made before its words were stored gets them read once, in the background, the first time it is spoken. */
export function fillMissingVoiceText(stored: unknown): void {
  const id = typeof stored === "string" ? (VOICE_TOKEN.test(stored) ? stored : VOICE_ADDRESS.exec(stored)?.[1]) : undefined;
  if (!id) return;
  const row = db.select({ transcript: clonedVoices.transcript }).from(clonedVoices).where(eq(clonedVoices.id, id)).get();
  if (!row || row.transcript?.trim()) return;
  const clip = readClonedVoiceClip(id);
  if (clip) void transcribeClonedVoiceOnce(id, clip.bytes, clip.mimeType).catch(() => null);
}

/** The household's voices as entries of the voice list (speech engine: the live clip engine, Chatterbox Turbo unless told otherwise). */
export function householdVoiceEntries(engine = "chatterbox-turbo"): StackVoice[] {
  return db.select().from(clonedVoices).all().map((row) => ({
    id: row.id, name: row.label, description: "A voice made at home.", language: "en", country: "unknown", gender: "unknown" as const,
    source: "cloned" as const, engine, onDisk: true, licence: null, revision: "1",
  }));
}
