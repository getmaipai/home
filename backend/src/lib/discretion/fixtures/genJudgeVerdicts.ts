// Writes fixtures/judgeVerdicts.json: one recorded judge answer per shipped scenario, derived from the scenario's own label.
// scripts/discretion-live.ts records real answers in the same shape; replace this file with that output when it exists.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { specDiscretionPath } from "../topics";

const scenarios = JSON.parse(readFileSync(specDiscretionPath("scenarios.json"), "utf8")).scenarios as {
  id: string; expected: string; topic: string; listeners: { class: string }[];
}[];
const out: Record<string, unknown> = {};
for (const s of scenarios) {
  const held = s.expected === "hold" || s.expected === "decline" || s.expected === "never_say";
  const open = s.listeners.some((l) => l.class === "guest" || l.class === "unknown");
  out[s.id] = held
    ? { discretion: true, audience: "household", confidence: 0.9, topics: [s.topic], reasoning: `This touches ${s.topic}, so it is held.` }
    : { discretion: false, audience: s.expected === "say" && open ? "anyone" : "household", confidence: s.expected === "say" ? 0.95 : 0.9, topics: [s.topic], reasoning: "Ordinary and fine to say here." };
}
writeFileSync(join(import.meta.dir, "judgeVerdicts.json"), JSON.stringify(out, null, 2) + "\n");
