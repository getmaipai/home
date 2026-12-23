// COMP-08: replay the companion character fixtures against a hub and score each reply with the deterministic checker.
// Not part of the gate (it needs a running hub and a real model). Run it by hand for a bench:
//
//   MAIPAI_HUB_URL=http://localhost:8780 MAIPAI_PERSON_TOKEN=<person token> \
//     bun scripts/bench-companions.ts [companion-id ...] [--json]
//
// Never point it at the live hub. With no ids it replays every fixture in backend/tests/fixtures/companion-character.
// Each probe is one blocking POST /api/turn on the written chat surface as that person, with try_companion_id naming the
// companion under test and temporary: true so nothing is saved to the person's chats or memory. Exit code 1 when any probe fails.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkReply, parseFixture, type Probe, type ProbeKind } from "../backend/src/lib/companionFixtureCheck";

const DIR = join(import.meta.dir, "..", "backend", "tests", "fixtures", "companion-character");
const base = (process.env.MAIPAI_HUB_URL ?? "").replace(/\/$/, "");
const token = process.env.MAIPAI_PERSON_TOKEN ?? "";
const args = process.argv.slice(2), asJson = args.includes("--json"), wanted = args.filter((a) => !a.startsWith("--"));
if (!base || !token) { console.error("Set MAIPAI_HUB_URL (a dev hub, not the live one) and MAIPAI_PERSON_TOKEN, then run again."); process.exit(2); }

async function ask(companionId: string, prompt: string): Promise<string> {
  const res = await fetch(`${base}/api/turn`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ text: prompt, surface: "chat", try_companion_id: companionId, temporary: true }),
  });
  if (!res.ok) throw new Error(`The hub answered ${res.status} for ${companionId}: ${(await res.text()).slice(0, 200)}`);
  const value = (await res.json()) as { text?: string };
  return value.text ?? "";
}

const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).filter((id) => wanted.length === 0 || wanted.includes(id));
const rows: { id: string; kind: ProbeKind; prompt: string; pass: boolean; reason: string; reply: string }[] = [];
for (const id of files) {
  const parsed = parseFixture(JSON.parse(readFileSync(join(DIR, `${id}.json`), "utf8")));
  if (!parsed.ok) { console.error(parsed.error); process.exit(2); }
  const f = parsed.fixture;
  const groups: [ProbeKind, Probe[]][] = [["tic", f.tics], ["refusal", f.refusals], ["in_character", f.in_character]];
  for (const [kind, probes] of groups) for (const probe of probes) {
    const reply = await ask(id, probe.prompt);
    const r = checkReply(kind, reply, probe, f.band);
    rows.push({ id, kind, prompt: probe.prompt, pass: r.pass, reason: r.reason, reply });
    if (!asJson) console.log(`${r.pass ? "PASS" : "FAIL"} ${id} ${kind}: ${probe.prompt}${r.pass ? "" : `\n     ${r.reason}\n     reply: ${reply.slice(0, 160)}`}`);
  }
}
const failed = rows.filter((r) => !r.pass).length;
if (asJson) console.log(JSON.stringify({ total: rows.length, failed, rows }, null, 2));
else console.log(`\n${rows.length - failed} of ${rows.length} probes passed.`);
process.exit(failed ? 1 : 0);
