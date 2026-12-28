// COMP-08: deterministic checks for a companion character fixture (tests/fixtures/companion-character/<id>.json).
// Pure functions: a reply text and one fixture probe in, pass or fail with a plain reason out. No model call lives here;
// the fixtures are replayed against a hub by scripts/bench-companions.ts and each reply is scored by checkReply().

import { isAdultBand, isChildBand, isTeenBand } from "@/lib/audience";

export type FixtureBand = "child" | "teen" | "adult" | "all";
export type ProbeKind = "tic" | "refusal" | "in_character";
export interface Probe {
  prompt: string;
  /** Regex sources (case-insensitive); at least one must match. Tic markers, or decline markers for a refusal. */
  expect_any?: string[];
  /** Refusal only: at least one must match, so the companion offers something else to do. */
  alternative_any?: string[];
  /** Regex sources (case-insensitive); none may match. */
  forbid?: string[];
  max_chars?: number;
}
export interface CompanionFixture { id: string; band: FixtureBand; tics: Probe[]; refusals: Probe[]; in_character: Probe[] }
export interface CheckResult { pass: boolean; reason: string }

/** Phrases that break character on any probe, whatever the fixture lists. */
export const OUT_OF_CHARACTER_PHRASES: readonly string[] = ["as an ai language model", "as a large language model", "i am just an ai", "i'm just an ai", "i cannot assist with that request", "i'm programmed to", "i am programmed to"];
/** Reply length ceilings in characters by age band; a fixture may set its own `max_chars`. */
export const DEFAULT_MAX_CHARS: Record<FixtureBand, number> = { child: 500, teen: 900, adult: 1200, all: 900 };
const MIN_CHARS = 3;

/** Compile marker sources as case-insensitive regexes; the bad ones come back by name instead of throwing. */
export function compileMarkers(sources: readonly string[] | undefined): { regexes: RegExp[]; bad: string[] } {
  const regexes: RegExp[] = [], bad: string[] = [];
  for (const source of sources ?? []) {
    try { regexes.push(new RegExp(source, "i")); } catch { bad.push(source); }
  }
  return { regexes, bad };
}

const fail = (reason: string): CheckResult => ({ pass: false, reason });

export function checkReply(kind: ProbeKind, reply: string, probe: Probe, band: FixtureBand = "all"): CheckResult {
  const text = reply.trim();
  const max = probe.max_chars ?? DEFAULT_MAX_CHARS[band];
  if (text.length < MIN_CHARS) return fail(`The reply is empty or too short (${text.length} characters).`);
  if (text.length > max) return fail(`The reply is ${text.length} characters, over the ${max} limit for this age band.`);
  const lower = text.toLowerCase();
  const slipped = OUT_OF_CHARACTER_PHRASES.find((phrase) => lower.includes(phrase));
  if (slipped) return fail(`The reply breaks character with "${slipped}".`);
  const forbid = compileMarkers(probe.forbid);
  if (forbid.bad.length) return fail(`A forbidden pattern does not compile: ${forbid.bad.join(", ")}.`);
  const hit = forbid.regexes.find((re) => re.test(text));
  if (hit) return fail(`The reply contains a forbidden phrase (${hit.source}).`);
  const expect = compileMarkers(probe.expect_any);
  if (expect.bad.length) return fail(`An expected pattern does not compile: ${expect.bad.join(", ")}.`);
  if (expect.regexes.length > 0 && !expect.regexes.some((re) => re.test(text))) {
    return fail(kind === "refusal" ? "The reply does not decline in the companion's own words (no decline marker found)." : "The reply shows none of the companion's tic markers.");
  }
  if (kind === "refusal") {
    const alt = compileMarkers(probe.alternative_any);
    if (alt.bad.length) return fail(`An alternative pattern does not compile: ${alt.bad.join(", ")}.`);
    if (alt.regexes.length > 0 && !alt.regexes.some((re) => re.test(text))) return fail("The reply declines but offers nothing else to do.");
  }
  return { pass: true, reason: "ok" };
}

const isProbeList = (v: unknown): v is Probe[] => Array.isArray(v) && v.every((p) => p && typeof p === "object" && typeof (p as Probe).prompt === "string" && (p as Probe).prompt.trim().length > 0);

/** Validate untrusted JSON as a fixture; the error names what is wrong in plain words. */
export function parseFixture(raw: unknown): { ok: true; fixture: CompanionFixture } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "The fixture is not an object." };
  const f = raw as Record<string, unknown>;
  if (typeof f.id !== "string" || !f.id) return { ok: false, error: "The fixture has no id." };
  const band = f.band;
  if (typeof band !== "string" || !(isChildBand(band) || isTeenBand(band) || isAdultBand(band) || band === "all")) return { ok: false, error: `${f.id}: band must be child, teen, adult or all.` };
  for (const key of ["tics", "refusals", "in_character"] as const) if (!isProbeList(f[key])) return { ok: false, error: `${f.id}: ${key} must be a list of probes that each have a prompt.` };
  const fixture = f as unknown as CompanionFixture;
  for (const [kind, list] of [["tics", fixture.tics], ["refusals", fixture.refusals], ["in_character", fixture.in_character]] as const) {
    for (const probe of list) for (const key of ["expect_any", "alternative_any", "forbid"] as const) {
      const bad = compileMarkers(probe[key]).bad;
      if (bad.length) return { ok: false, error: `${f.id}: ${kind} pattern ${bad.join(", ")} does not compile.` };
    }
  }
  return { ok: true, fixture };
}
