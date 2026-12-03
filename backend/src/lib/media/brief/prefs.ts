import { z } from "zod";
import type { PersonRow } from "@/types";
import { getPersonSettingValue, setValue } from "@/lib/settings";
import type { DefaultPrefs } from "./defaults";

export const RICHNESS = ["light", "normal", "rich"] as const;
export type PrefKey = "look" | "pace" | "place" | "neverMusic" | "useMyWordsExactly" | "richness";
export const BriefPrefs = z.object({
  richness: z.enum(RICHNESS), useMyWordsExactly: z.boolean(), look: z.string().max(80).nullable(), pace: z.enum(["slow", "normal", "quick"]).nullable(),
  neverMusic: z.boolean(), place: z.string().max(80).nullable(), cast: z.array(z.string().max(80)).max(6),
  overrides: z.record(z.string(), z.object({ count: z.number().int().min(1).max(99), offered: z.boolean() })),
}).strict();
export type BriefPrefs = z.infer<typeof BriefPrefs>;

export function defaultPrefs(): BriefPrefs {
  return { richness: "normal", useMyWordsExactly: false, look: null, pace: null, neverMusic: false, place: null, cast: [], overrides: {} };
}

export function readPrefs(raw: unknown): BriefPrefs {
  try {
    const value: unknown = typeof raw === "string" ? (raw ? JSON.parse(raw) : undefined) : raw;
    if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value)) return defaultPrefs();
    const source = value as Record<string, unknown>;
    const allowed = new Set(Object.keys(defaultPrefs()));
    if (Object.keys(source).some((key) => !allowed.has(key))) return defaultPrefs();
    const parsed = BriefPrefs.safeParse({ ...defaultPrefs(), ...source });
    return parsed.success ? parsed.data : defaultPrefs();
  } catch { return defaultPrefs(); }
}

export function recordOverride(prefs: BriefPrefs, key: PrefKey, value: string): { prefs: BriefPrefs; offer: { key: PrefKey; value: string } | null } {
  if (value.length > 80) return { prefs, offer: null };
  const id = `${key}:${value}`;
  const previous = prefs.overrides[id] ?? { count: 0, offered: false };
  const count = Math.min(99, previous.count + 1);
  const offer = !previous.offered && count === 3 ? { key, value } : null;
  return { prefs: { ...prefs, overrides: { ...prefs.overrides, [id]: { count, offered: previous.offered || offer !== null } } }, offer };
}

export function acceptDefault(prefs: BriefPrefs, key: PrefKey, value: string, lane: "child" | "teen" | "adult" | "general"): BriefPrefs {
  if (key === "look" && lane === "child") return prefs;
  if (value.length > 80) return prefs;
  switch (key) {
    case "look": case "place": return { ...prefs, [key]: value };
    case "pace": return ["slow", "normal", "quick"].includes(value) ? { ...prefs, pace: value as BriefPrefs["pace"] } : prefs;
    case "neverMusic": case "useMyWordsExactly": return value === "true" || value === "false" ? { ...prefs, [key]: value === "true" } : prefs;
    case "richness": return (RICHNESS as readonly string[]).includes(value) ? { ...prefs, richness: value as BriefPrefs["richness"] } : prefs;
  }
}

export function clearPrefs(): BriefPrefs { return defaultPrefs(); }

export function effectivePrefs(prefs: BriefPrefs, lane: "child" | "teen" | "adult" | "general"): BriefPrefs {
  if (lane !== "child") return prefs;
  return { ...prefs, look: null, richness: prefs.richness === "light" ? "normal" : prefs.richness };
}

export function toDefaultPrefs(prefs: BriefPrefs): DefaultPrefs {
  return { look: prefs.look, pace: prefs.pace, place: prefs.place, neverMusic: prefs.neverMusic };
}

export const personPrefsStore = {
  read(actor: PersonRow): BriefPrefs {
    try { return readPrefs(getPersonSettingValue(actor, "media.brief.prefs")); } catch { return defaultPrefs(); }
  },
  write(actor: PersonRow, prefs: BriefPrefs): void {
    try { setValue(actor, `person:${actor.id}`, "media.brief.prefs", JSON.stringify(BriefPrefs.parse(prefs))); } catch { /* A refused or malformed write leaves the saved preference unchanged. */ }
  },
};
