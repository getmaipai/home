import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { TIMEOUTS } from "../src/lib/timeouts";

// OPS-12: the turn path reads its network and engine time limits from the one table in lib/timeouts.ts.
// A bare number handed to setTimeout or AbortSignal.timeout in a turn-path file fails here.

const LIB = join(import.meta.dir, "../src/lib");
const TURN_PATH_FILES = ["llm.ts", "hostedSearch.ts", "webSearchBudget.ts", "packageHost.ts", "sttSession.ts", "speechJobs.ts", "hearStack.ts"];
const TURN_PATH_DIRS = ["turnMachine", "stack"];

/** Arguments of the call that opens at `open` (the index of its "("), split at top-level commas. */
function callArgs(source: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0; let start = open + 1; let quote = "";
  for (let i = open; i < source.length; i++) {
    const c = source[i]!;
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
    if (c === "\"" || c === "'" || c === "`") { quote = c; continue; }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") { depth--; if (depth === 0) { args.push(source.slice(start, i)); return args; } }
    else if (c === "," && depth === 1) { args.push(source.slice(start, i)); start = i + 1; }
  }
  return args;
}

/** A number written as the limit of a timer call (also as the fallback after ??). 0 (a yield to the event loop) is not a limit. */
export function findBareTimeouts(source: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(/\b(setTimeout|AbortSignal\.timeout)\(/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const args = callArgs(source, open);
    const limit = (m[1] === "setTimeout" ? args[1] : args[0])?.trim() ?? "";
    const literal = /(?:^|\?\?\s*)(\d[\d_]*)$/.exec(limit);
    if (literal && Number(literal[1]!.replace(/_/g, "")) !== 0) found.push(`${m[1]}(... ${limit})`);
  }
  return [...new Set(found)];
}

function turnPathSources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push({ file: relative(LIB, full), text: readFileSync(full, "utf8") });
    }
  };
  for (const f of TURN_PATH_FILES) out.push({ file: f, text: readFileSync(join(LIB, f), "utf8") });
  for (const d of TURN_PATH_DIRS) walk(join(LIB, d));
  return out;
}

describe("OPS-12 timeout guard", () => {
  test("canary: catches a bare number in a timer call, leaves a table read and a zero yield alone", () => {
    expect(findBareTimeouts("const t = setTimeout(() => abort(), 5_000);")).toHaveLength(1);
    expect(findBareTimeouts("await fetch(u, { signal: AbortSignal.timeout(8000) });")).toHaveLength(1);
    expect(findBareTimeouts("await new Promise((resolve) => setTimeout(resolve, 250));")).toHaveLength(1);
    expect(findBareTimeouts("const t = setTimeout(() => abort(), TIMEOUTS.engineStallMs);")).toHaveLength(0);
    expect(findBareTimeouts("signal: AbortSignal.timeout(TIMEOUTS.hearStackMs)")).toHaveLength(0);
    expect(findBareTimeouts("setTimeout(() => resolve(null), 0)")).toHaveLength(0);
    expect(findBareTimeouts("setTimeout(() => { a(); b(1, 2); }, 10)")).toHaveLength(1);
    expect(findBareTimeouts("setTimeout(() => resolve(null), opts.deadlineMs ?? 10_000)")).toHaveLength(1);
    expect(findBareTimeouts("setTimeout(() => resolve(null), opts.deadlineMs ?? TIMEOUTS.claimCoverageMs)")).toHaveLength(0);
  });

  test("no turn-path file hands a bare number to setTimeout or AbortSignal.timeout", () => {
    const sources = turnPathSources();
    expect(sources.length).toBeGreaterThan(40);
    const offenders = sources.flatMap((s) => findBareTimeouts(s.text).map((hit) => `${s.file}: ${hit}`));
    expect(offenders).toEqual([]);
  });

  test("the migrated limits keep their old values in the table", () => {
    expect(TIMEOUTS).toMatchObject({
      streamIdleMs: 120_000, backboneWaitMs: 4_000, showImagesLeadWaitMs: 600, emptyRetryMaxMs: 10_000, showImagesReaskMs: 8_000,
      searxngPageMs: 10_000, homeAssistantMs: 5_000, packageFetchMs: 10_000, hostedSearchMs: 8_000, claimCoverageMs: 10_000, audioEventsMs: 5_000,
      wikipediaPaceStepMs: 250, researchSearchPaceStepMs: 500, speechTurnPollMs: 250, endpointerAskMs: 250, recoveryWriterHeadStartMs: 40, endpointCheckDelayMs: 10,
    });
  });
});
