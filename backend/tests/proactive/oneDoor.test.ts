import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// PROACT: one door for a robot that speaks first. Every spoken line a source starts on its own goes through `propose`
// (src/lib/proactive/propose.ts), which asks the governor. A new direct send of an announce, offer or notify command
// fails here until it is routed through the door or listed below with the reason it is allowed.
const SRC = join(import.meta.dir, "../../src");
const SEND = /(issueDeviceCommand|sendEphemeralDeviceCommand|sendEphemeralDeviceCommandForAck|sendEphemeralCommandWithId)\(\s*[^,()]+(?:\([^)]*\))?[^,]*,\s*"(announce|offer|notify)"/g;

// routes/devices.ts also sends announce, but with a `kind` variable for the owner's own 'say this' test command (a person asked).
/** file -> the kinds it may send directly, and why. */
const ALLOWED: Record<string, { kinds: string[]; why: string }> = {
  "lib/proactive/propose.ts": { kinds: ["announce"], why: "the door itself" },
  "lib/robotOffers.ts": { kinds: ["offer"], why: "an offer answers speech the robot just heard; it asks first and has its own gates (may_address, quiet hours, calls, budget, backoff)" },
  "lib/notifications.ts": { kinds: ["notify"], why: "a silent card on the robot's screen (a 'waiting' form unless the type is public); the robot never speaks it" },
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

describe("one door for proactive speech", () => {
  const found = new Map<string, Set<string>>();
  for (const file of walk(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(SEND)) {
      const key = relative(SRC, file);
      found.set(key, (found.get(key) ?? new Set()).add(match[2]!));
    }
  }

  test("no source sends announce, offer or notify except through the door or the listed exceptions", () => {
    const violations: string[] = [];
    for (const [file, kinds] of found) for (const kind of kinds) if (!ALLOWED[file]?.kinds.includes(kind)) violations.push(`${file} sends "${kind}" directly; use propose() from lib/proactive/propose.ts`);
    expect(violations).toEqual([]);
  });

  test("every listed exception still sends what it is listed for", () => {
    for (const [file, { kinds }] of Object.entries(ALLOWED)) for (const kind of kinds) expect(found.get(file)?.has(kind), `${file} no longer sends "${kind}": remove it from ALLOWED`).toBe(true);
  });
});
