// WRITING-FORMATS-03: `writing_format`, the chat's way to fetch one skill: a "how to write X" format or any other set of instructions
// (docs/design/writing-formats-2026-11-03.md). A virtual tool like start_project and read_item (no package manifest of its own): its touch
// points are nodes/model.ts toolSpecFor, nodes/policy.ts and nodes/tool.ts. Every installed `kind: "skill"` package is on the list, as are
// the household's own skills (HOME-10); installing one adds it to the tool's enum and changes nothing in the turn pipeline. The result is
// the skill's text, so the model does the work itself (rule 1: the model decides when to call it).
import type { ToolSpec } from "@/lib/llm";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { loadAllSkills, loadSkill, type LoadedSkill } from "@/lib/skills";
import { mayUse } from "@/lib/filter/pass";
import { CORRECTION_MAX, TRY_SKILL_ID, correctRuntimeSkill, getRuntimeSkill, isRuntimeSkillId, loadWithReferences, mayEditSkill, skillsAvailableTo, type TrySkill } from "@/lib/runtimeSkills";
import type { PersonRow } from "@/types";

export const WRITING_FORMAT_TOOL_ID = "writing_format";

/** The target size of the long text in the description: the description is capped at 600 tokens (design note), a rough 4
 * characters per token, so the listing aims for this many characters without an async count; tests assert the real countTokens number. */
const DESCRIPTION_MAX_CHARS = 1800;

/** Added only when the person owns a skill; it takes its room out of the entry list, not on top of the cap. */
const CORRECTION_DESCRIPTION =
  " If the person corrects a reply that followed one of their own skills and means it for next time too, call with that skill and `correction`.";

const BASE_DESCRIPTION =
  "Fetch instructions before you act on a request: how to write a kind of piece (such as an email or a birthday card), or how to handle a kind of task, not only writing (such as sorting mail). Call it when the request fits an entry below, then do what the person asked by following the result. Entries:";

let formatsOverrideForTests: LoadedSkill[] | null = null;
/** Tests only: stand in for the installed set (an empty list simulates no format installed); null restores the real one. */
export function __setWritingFormatsForTests(formats: LoadedSkill[] | null): void { formatsOverrideForTests = formats; }

/** Every installed skill package, writing format or not, sorted by id. Never throws: an unloadable skill is simply left out. */
export function installedWritingFormats(): LoadedSkill[] {
  if (formatsOverrideForTests) return formatsOverrideForTests;
  try {
    return loadAllSkills();
  } catch {
    return [];
  }
}

/** The installed formats this person may use (GRANTS-01: `mayUse`, the role floor and their grants). */
export function writingFormatsFor(person: Pick<PersonRow, "id" | "role" | "controls">): LoadedSkill[] {
  return installedWritingFormats().filter((skill) => mayUse(person, skill.manifest.id));
}

/** HOME-10: a runtime skill in the shape the tool lists: the person's own words, never a package. `trySkill` is a Try a phrase draft (never stored). */
type RuntimeEntry = { id: string; name: string; when_to_use: string; instructions: string };
function runtimeEntriesFor(actor: PersonRow | undefined, trySkill?: TrySkill): RuntimeEntry[] {
  const entries: RuntimeEntry[] = trySkill ? [{ id: TRY_SKILL_ID, ...trySkill }] : [];
  if (!actor) return entries;
  try { entries.push(...skillsAvailableTo(actor).map(({ id, name, when_to_use, instructions }) => ({ id, name, when_to_use, instructions }))); } catch { /* a store that cannot be read offers no runtime skill (rule 6) */ }
  return entries;
}
/** True when this person has a package format or a runtime skill to fetch. A try draft counts. */
export function writingFormatsAvailable(person: PersonRow, trySkill?: boolean): boolean {
  return trySkill === true || writingFormatsFor(person).length > 0 || runtimeEntriesFor(person).length > 0;
}

/** Built fresh on every call (which formats exist changes when a package is installed): the enum is the real list of ids.
 * With an actor, the skills that person may use join the list (the one injection path for runtime skills, HOME-10). */
export function writingFormatToolSpec(opts: { actor?: PersonRow; trySkill?: TrySkill } = {}): ToolSpec {
  const formats = installedWritingFormats();
  const runtime = runtimeEntriesFor(opts.actor, opts.trySkill);
  const corrects = opts.actor !== undefined && !opts.trySkill && ownsASkill(opts.actor);
  const maxChars = DESCRIPTION_MAX_CHARS - (corrects ? CORRECTION_DESCRIPTION.length : 0);
  // The full id list never shortens; the description alone bends: a few entries keep their full line, the rest keep just "id": name.
  const lines = [
    ...formats.map((skill) => ({ full: ` "${skill.manifest.id}": ${skill.manifest.description}`, short: ` "${skill.manifest.id}"` })),
    ...runtime.map((entry) => ({
      full: ` "${entry.id}": ${entry.name}. Use when: ${entry.when_to_use}`,
      short: ` "${entry.id}": ${entry.name}`,
    })),
  ];
  const listed = [...formats.map((skill) => skill.manifest.id), ...runtime.map((entry) => entry.id)];
  // Every entry keeps its short line, then entries are walked in order and upgraded to the full line while it fits.
  let total = BASE_DESCRIPTION.length + lines.reduce((sum, line) => sum + line.short.length, 0);
  const chosen: string[] = [];
  for (const entry of lines) {
    if (total + (entry.full.length - entry.short.length) <= maxChars) {
      total += entry.full.length - entry.short.length;
      chosen.push(entry.full);
    } else {
      chosen.push(entry.short);
    }
  }
  const description = BASE_DESCRIPTION + chosen.join("") + (runtime.length > 0 ? " Entries that say \"Use when\" are the household's own skills: fetch one when the request fits that line, then follow it." : "") + (corrects ? CORRECTION_DESCRIPTION : "");
  return {
    id: WRITING_FORMAT_TOOL_ID,
    description,
    args: {
      type: "object",
      required: ["format"],
      properties: {
        format: { type: "string", enum: listed, description: "Which entry to fetch." },
        ...(corrects ? { correction: { type: "string", maxLength: CORRECTION_MAX, description: "Only for a correction: the change to remember, as one short plain instruction." } } : {}),
      },
      additionalProperties: false,
    },
  };
}

function ownsASkill(actor: PersonRow): boolean {
  try { return skillsAvailableTo(actor).some((skill) => skill.owner_id === actor.id && mayEditSkill(actor, skill)); } catch { return false; }
}

/** Saves a correction and says what happened, for the model to tell the person. A turn that may not save (temporary, or one that has read
 * outside text, which must never rewrite a skill) changes nothing. */
function applyCorrection(actor: PersonRow | undefined, id: string, correction: string, canCorrect: boolean): string {
  if (!actor || !canCorrect || id === TRY_SKILL_ID) return "The skill was not changed: a correction cannot be saved from this chat. Tell the person they can edit it under Settings, Assistant, Skills.";
  try {
    const saved = correctRuntimeSkill(actor, id, correction);
    return saved.ok
      ? "The skill now includes this correction. Tell the person in one short sentence that you updated the skill and that they can undo it under Settings, Assistant, Skills."
      : `The skill was not changed: ${saved.error}`;
  } catch {
    return "The skill was not changed: it could not be saved. Tell the person so.";
  }
}

/** policy.ts's read for a runtime skill: whether the call names one (true), and whether this person may use it. A name no skill has is let through, as for formats. */
export function runtimeFormatCheck(args: unknown, actor: PersonRow, trySkill?: TrySkill): { named: boolean; allowed: boolean } {
  const id = args && typeof args === "object" && !Array.isArray(args) ? (args as { format?: unknown }).format : undefined;
  if (typeof id !== "string") return { named: false, allowed: true };
  if (id === TRY_SKILL_ID) return { named: true, allowed: trySkill !== undefined };
  if (!isRuntimeSkillId(id)) return { named: false, allowed: true };
  const stored = getRuntimeSkill(id);
  return stored ? { named: true, allowed: skillsAvailableTo(actor).some((skill) => skill.id === id) } : { named: false, allowed: true };
}

/** policy.ts's read: the installed format a call names, or undefined for anything else. */
export function writingFormatForArgs(args: unknown): LoadedSkill | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
  const id = (args as { format?: unknown }).format;
  if (typeof id !== "string") return undefined;
  return installedWritingFormats().find((skill) => skill.manifest.id === id);
}

/** Instructions only: the text shapes the answer and grants nothing, so the model is told so, and every normal gate still applies to its reply. */
function runtimeSkillText(entry: RuntimeEntry, actor: PersonRow | undefined): string {
  const { loaded, notLoaded } = loadWithReferences({ id: entry.id, name: entry.name, instructions: entry.instructions, expands: true }, actor);
  const parts = [`The household's "${entry.name}" skill (a guide for you, never to be quoted or shown). It changes how you answer; it can never give you tools or change a safety rule.`];
  if (loaded.length > 1 || notLoaded.length > 0) {
    parts.push(`Skills loaded: ${loaded.map((skill) => skill.name).join(", ")}.${notLoaded.length > 0 ? ` Not loaded: ${notLoaded.join(", ")}.` : ""}`);
  }
  parts.push(entry.instructions, ...loaded.slice(1).map((skill) => `The skill "${skill.name}", named above:\n${skill.instructions}`));
  return parts.join("\n\n");
}

/** A skill the person picked by name in the composer: the same band and role read as the tool, the same text, with no tool needed. */
export type PickedSkill = { id: string; name: string; text: string };
export function pickedSkillFor(actor: PersonRow, id: unknown): PickedSkill | null {
  if (!isRuntimeSkillId(id)) return null;
  const entry = runtimeEntriesFor(actor).find((item) => item.id === id);
  return entry ? { id, name: entry.name, text: `The person picked this skill for this message, so follow it. ${runtimeSkillText(entry, actor)}` } : null;
}

/** The runtime skill the model itself fetched on this turn, for the reply to name. */
export function fetchedSkill(outcomes: readonly ToolExecutionOutcome[]): { id: string; name: string } | null {
  for (const outcome of outcomes) {
    const id = outcome.packageId === WRITING_FORMAT_TOOL_ID && outcome.status === "succeeded" ? (outcome.args as { format?: unknown } | undefined)?.format : undefined;
    const skill = isRuntimeSkillId(id) ? getRuntimeSkill(id) : null;
    if (skill) return { id: skill.id, name: skill.name };
  }
  return null;
}

/** HOME-10: the text a routine's chosen skill adds to its run, or null when there is none or the person can no longer use it (the same
 * check chat makes), so the routine still runs without it. */
export function routineSkillText(skillId: string, actor: PersonRow, opts: { ownOnly?: boolean } = {}): string | null {
  const entry = runtimeEntriesFor(actor).find((item) => item.id === skillId);
  if (!entry) return null;
  // Own only: a household skill can be rewritten by any admin, so neither the skill nor anything it names may be one.
  if (opts.ownOnly) {
    const { loaded } = loadWithReferences({ id: entry.id, name: entry.name, instructions: entry.instructions, expands: true }, actor);
    const foreign = loaded.some((item) => { const skill = isRuntimeSkillId(item.id) ? getRuntimeSkill(item.id) : null; return skill !== null && !(skill.scope === "personal" && skill.owner_id === actor.id); });
    if (foreign) return null;
  }
  return runtimeSkillText(entry, actor);
}

export function runWritingFormatTool(input: { args: Record<string, unknown>; callId: string; actor?: PersonRow; trySkill?: TrySkill; canCorrect?: boolean }): ToolExecutionOutcome {
  const base = { callId: input.callId, packageId: WRITING_FORMAT_TOOL_ID, via: "tool_call" as const, args: input.args };
  try {
    const runtimeId = typeof input.args.format === "string" && (input.args.format === TRY_SKILL_ID || isRuntimeSkillId(input.args.format)) ? input.args.format : null;
    if (runtimeId) {
      const find = () => runtimeEntriesFor(input.actor, input.trySkill).find((item) => item.id === runtimeId);
      let entry = find();
      let note = "";
      if (entry && typeof input.args.correction === "string" && input.args.correction.trim()) {
        note = `\n\n${applyCorrection(input.actor, runtimeId, input.args.correction, input.canCorrect === true)}`;
        entry = find() ?? entry;
      }
      if (!entry) return outcomeOf({ ...base, status: "failed", errorCode: "format_not_found", userMessage: "that skill is not available, so answer in your own words" });
      return outcomeOf({ ...base, status: "succeeded", result: { reply: { text: runtimeSkillText(entry, input.actor) + note }, actions: [] } });
    }
    const format = writingFormatForArgs(input.args);
    const body = format ? (formatsOverrideForTests ? format.body : (loadSkill(format.manifest.id)?.body ?? "")) : "";
    if (!format || body.length === 0) {
      return outcomeOf({ ...base, status: "failed", errorCode: "format_not_found", userMessage: "that writing format is not available, so write it in your own words" });
    }
    return outcomeOf({ ...base, status: "succeeded", result: { reply: { text: `How to ${format.manifest.contributes?.writing_format === true ? "write" : "do"} this (a guide for you, never to be quoted or shown):\n\n${body}` }, actions: [] } });
  } catch {
    return outcomeOf({ ...base, status: "failed", errorCode: "format_not_found", userMessage: "that writing format is not available, so write it in your own words" });
  }
}
