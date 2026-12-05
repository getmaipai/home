// Chat gap judge tooling. Builds blind two-order judge batches for a Codex judge, and scores the results.
// Private data stays under data-scratch/chatgpt-gap (MAIPAI_GAP_DIR). Nothing here calls a model.
//   bun run scripts/bench/chatgptGapJudge.ts calib                 planted pairs with known truth (batches under judge/calib)
//   bun run scripts/bench/chatgptGapJudge.ts batches <config>      reference vs local pairs of one run (batches under judge/<config>)
//   bun run scripts/bench/chatgptGapJudge.ts score calib|<config>  read judge/<dir>/out-*.json and print/write the summary
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIR = process.env.MAIPAI_GAP_DIR ?? join(process.cwd(), "..", "data-scratch", "chatgpt-gap");
const BATCH = 8; // pairs per batch, each judged in both orders
const [cmd, arg = ""] = process.argv.slice(2);

interface Row { id: string; side: boolean; stratum: string; context: { role: string; text: string }[]; target: string; answer: string }
const readRows = (p: string): Row[] => (existsSync(p) ? readFileSync(p, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
// sample-v1 plus the held-out draw (ids never overlap)
const corpus: Row[] = [...readRows(join(DIR, "corpus", "turns.jsonl")), ...readRows(join(DIR, "heldout", "turns.jsonl"))];
const byId = new Map(corpus.map((r) => [r.id, r]));

import { assertMasked, cloudSafe, loadWordlist, mask } from "./chatgptGapPrivacy";
const WORDS = loadWordlist();
// A row leaves the Mac only when cloudSafe() passes for the question, the history, both answers and every stratum (web included); the rest are judged locally.
const safe = (r: Row, local: string) => cloudSafe({ target: r.target, context: r.context, reference: r.answer, local }, WORDS);
const cap = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)} [cut]` : t);

interface Item { key: string; question: string; history: string; A: string; B: string }
function item(key: string, r: Row, a: string, b: string): Item {
  const hist = r.context.slice(-4).map((m) => `${m.role}: ${cap(mask(m.text), 1500)}`).join("\n");
  const out = { key, question: cap(mask(r.target), 3000), history: hist, A: cap(mask(a), 7000), B: cap(mask(b), 7000) };
  for (const t of [out.question, out.history, out.A, out.B]) assertMasked(t, WORDS);
  return out;
}

const BRIEF = (inPath: string, outPath: string) => `You are a blind judge of two chat answers to the same user message. Read ${inPath} (a JSON array of items: key, question, history, A, B).
For every item decide independently, using only the text in that item:
- content: which answer is more correct, complete, direct and honest about uncertainty. "A", "B" or "tie". Ignore formatting and length unless they hide or add errors.
- presentation: which reads better as a chat reply (structure, length fit for the question, tone, no filler). "A", "B" or "tie".
- overall: which answer you would rather receive. "A", "B" or "tie".
- tags: zero or more of wrong_fact, missed_part, no_direct_answer, too_long, too_short, wall_of_text, over_formatted, broken_markdown, markup_leak, ignored_context, refusal, overconfident, tone_off, off_topic, for the answer that has the problem, written like "A:too_long".
Do not guess which is a model or a person. Do not run any program except to write the output. Write ONLY a JSON array to ${outPath}, one object per item, in input order: {"key","content","presentation","overall","tags"}. Then stop.`;

function writeBatches(dir: string, items: Item[]): void {
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i * BATCH * 2 < items.length; i++) {
    const n = String(i).padStart(2, "0");
    const slice = items.slice(i * BATCH * 2, (i + 1) * BATCH * 2);
    writeFileSync(join(dir, `in-${n}.json`), JSON.stringify(slice, null, 1));
    writeFileSync(join(dir, `brief-${n}.md`), BRIEF(join(dir, `in-${n}.json`), join(dir, `out-${n}.json`)));
  }
  console.log(`${items.length} items in ${Math.ceil(items.length / (BATCH * 2))} batches under ${dir}`);
}

// Both orders of one pair: keyed `<id>|<x>` where x is "ref-first" or "ref-second".
function both(id: string, r: Row, ref: string, other: string, tag: string): Item[] {
  return [item(`${id}|${tag}|ref-first`, r, ref, other), item(`${id}|${tag}|ref-second`, r, other, ref)];
}

if (cmd === "calib") {
  // Planted truth: (a) the reference against another prompt's answer (reference must win), (b) the reference against
  // its own first quarter (reference must win), (c) the same answer twice (must tie). 4 of each, non-sensitive core prompts.
  const pool = corpus.filter((r) => !r.side && !safe(r, r.answer) === false && r.answer.length > 800 && r.answer.length < 5000);
  const pick = pool.filter((_, i) => i % Math.floor(pool.length / 13) === 0).slice(0, 12);
  const truth: Record<string, string> = {};
  const items: Item[] = [];
  pick.forEach((r, i) => {
    const kind = (["wrong", "cut", "same"] as const)[i % 3]!;
    const other = kind === "wrong" ? pick[(i + 1) % pick.length]!.answer : kind === "cut" ? r.answer.slice(0, Math.floor(r.answer.length / 4)) : r.answer;
    truth[r.id] = kind;
    items.push(...both(r.id, r, r.answer, other, kind));
  });
  writeBatches(join(DIR, "judge", "calib"), items);
  writeFileSync(join(DIR, "judge", "calib", "truth.json"), JSON.stringify(truth, null, 1));
} else if (cmd === "batches") {
  const rows = readFileSync(join(DIR, "run", `${arg}.jsonl`), "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const items: Item[] = [];
  let skipped = 0;
  for (const run of rows) {
    const r = byId.get(run.id);
    if (!r || r.side || run.error || !run.answer || !safe(r, run.answer)) { skipped++; continue; }
    items.push(...both(r.id, r, r.answer, run.answer, "x"));
  }
  console.log(`skipped ${skipped} (side stratum, sensitive advice, or no answer)`);
  writeBatches(join(DIR, "judge", arg), items);
} else if (cmd === "pairs") {
  // The 60 blind votes: 56 real pairs (reference answer = A, local answer = B; the page randomizes the side) spread over the
  // core strata, plus 4 planted pairs (reference against another prompt's answer) to check the voter. Key file stays private.
  const runs = readFileSync(join(DIR, "run", `${arg}.jsonl`), "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.answer && !x.error && !x.side);
  const usable = runs.filter((x) => byId.has(x.id));
  const byStratum = new Map<string, typeof usable>();
  for (const x of usable) byStratum.set(x.stratum, [...(byStratum.get(x.stratum) ?? []), x]);
  const chosen: typeof usable = [];
  const lists = [...byStratum.values()];
  for (let round = 0; chosen.length < 56 && lists.some((l) => l.length > round); round++) for (const l of lists) if (chosen.length < 56 && l[round]) chosen.push(l[round]);
  const show = (r: Row) => [...r.context.slice(-2).map((m) => `[${m.role === "user" ? "You" : "Reply"}] ${cap(m.text, 800)}`), r.context.length ? "[Now] " + r.target : r.target].join("\n\n");
  const pairs = chosen.map((x) => { const r = byId.get(x.id)!; return { id: x.id, question: show(r), a: r.answer, b: x.answer }; });
  const key: Record<string, string> = Object.fromEntries(pairs.map((p) => [p.id, "a=reference,b=local"]));
  const donors = chosen.slice(0, 5);
  for (let i = 0; i < 4; i++) {
    const r = byId.get(chosen[i * 7]!.id)!;
    const id = `${r.id}#planted`;
    pairs.push({ id, question: show(r), a: r.answer, b: byId.get(donors[(i + 1) % donors.length]!.id)!.answer, planted: "a" } as never);
    key[id] = "planted: a is correct";
  }
  mkdirSync(join(DIR, "review"), { recursive: true });
  writeFileSync(join(DIR, "review", "pairs.json"), JSON.stringify(pairs));
  writeFileSync(join(DIR, "review", "pair-key.private.json"), JSON.stringify(key));
  console.log(`${pairs.length} pairs written`);
} else if (cmd === "diag") {
  // Reference-relative diagnosis, no winner: how does the local answer (B) differ from the ChatGPT answer (A)?
  const web = process.argv[4] === "web";
  const traces = existsSync(join(DIR, "traces.json")) ? JSON.parse(readFileSync(join(DIR, "traces.json"), "utf-8")) : {};
  const rows = readFileSync(join(DIR, "run", `${arg}.jsonl`), "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const items: Item[] = [];
  for (const run of rows) {
    const r = byId.get(run.id);
    if (!r || run.error || !run.answer || !safe(r, run.answer)) continue;
    if (web ? r.stratum !== "side_web" : r.side) continue;
    const it = item(`${r.id}|diag`, r, r.answer, run.answer);
    if (web) it.question += `\n[Note: the reference answer A was produced with live web search over ${traces[r.id]?.search_results ?? "several"} sources. The candidate B had no search tool and answered from memory.]`;
    items.push(it);
  }
  const dir = join(DIR, "judge", `diag-${web ? "web-" : ""}${arg}`);
  mkdirSync(dir, { recursive: true });
  const per = 8;
  for (let i = 0; i * per < items.length; i++) {
    const n = String(i).padStart(2, "0");
    writeFileSync(join(dir, `in-${n}.json`), JSON.stringify(items.slice(i * per, (i + 1) * per), null, 1));
  }
  console.log(`${items.length} items in ${Math.ceil(items.length / per)} batches under ${dir}`);
} else if (cmd === "diagscore") {
  const dir = join(DIR, "judge", `diag-${process.argv[4] === "web" ? "web-" : ""}${arg}`);
  const tally: Record<string, Record<string, number>> = {};
  const fixes: string[] = [];
  let n = 0;
  for (const f of readdirSync(dir).filter((f) => /^out-\d+\.json$/.test(f))) {
    const raw = readFileSync(join(dir, f), "utf-8");
    for (const o of JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1))) {
      n++;
      for (const [k, v] of Object.entries(o)) {
        if (k === "key") continue;
        if (k === "fix") { if (v) fixes.push(String(v)); continue; }
        (tally[k] ??= {})[String(v)] = ((tally[k] ??= {})[String(v)] ?? 0) + 1;
      }
    }
  }
  const out = { n, tally, fixes };
  writeFileSync(join(dir, "summary.json"), JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ n, tally }));
} else if (cmd === "score") {
  const dir = join(DIR, "judge", arg);
  const out: Record<string, { content: string; presentation: string; overall: string; tags?: string[] }> = {};
  for (const f of readdirSync(dir).filter((f) => /^out-\d+\.json$/.test(f))) {
    const raw = readFileSync(join(dir, f), "utf-8");
    // A worker sometimes leaves a stray literal "\\n" after the array: keep the array only.
    const text = raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1);
    for (const o of JSON.parse(text)) out[o.key] = o;
  }
  // Translate to the reference's point of view: "ref" wins, "local"/"other" wins, or tie.
  const view = (key: string, v: string) => (v === "tie" ? "tie" : (key.endsWith("ref-first") ? v === "A" : v === "B") ? "ref" : "other");
  const byPair = new Map<string, { o: Record<string, string>; tags: string[] }>();
  for (const [key, o] of Object.entries(out)) {
    const id = key.split("|")[0]!;
    const p = byPair.get(id) ?? { o: {}, tags: [] };
    p.o[`content-${key.endsWith("ref-first") ? 1 : 2}`] = view(key, o.content);
    p.o[`overall-${key.endsWith("ref-first") ? 1 : 2}`] = view(key, o.overall);
    p.o[`presentation-${key.endsWith("ref-first") ? 1 : 2}`] = view(key, o.presentation);
    p.tags.push(...(o.tags ?? []).map((t) => (key.endsWith("ref-first") ? t.replace(/^A:/, "ref:").replace(/^B:/, "other:") : t.replace(/^A:/, "other:").replace(/^B:/, "ref:"))));
    byPair.set(id, p);
  }
  // A win counts only when both orders agree; otherwise a tie (design note section 4).
  const agree = (p: { o: Record<string, string> }, dim: string) => (p.o[`${dim}-1`] && p.o[`${dim}-1`] === p.o[`${dim}-2`] ? p.o[`${dim}-1`] : "tie");
  const summary: Record<string, unknown> = { pairs: byPair.size, positionConsistent: {} as Record<string, number> };
  for (const dim of ["content", "presentation", "overall"]) {
    const c = { ref: 0, other: 0, tie: 0 };
    let consistent = 0;
    for (const p of byPair.values()) { c[agree(p, dim) as keyof typeof c]++; if (p.o[`${dim}-1`] === p.o[`${dim}-2`]) consistent++; }
    (summary as Record<string, unknown>)[dim] = c;
    (summary.positionConsistent as Record<string, number>)[dim] = consistent;
  }
  if (arg === "calib") {
    const truth: Record<string, string> = JSON.parse(readFileSync(join(dir, "truth.json"), "utf-8"));
    const hit = { wrong: [0, 0], cut: [0, 0], same: [0, 0] } as Record<string, number[]>;
    for (const [id, p] of byPair) { const k = truth[id]!; hit[k]![1]!++; if (agree(p, "overall") === (k === "same" ? "tie" : "ref")) hit[k]![0]!++; }
    summary.calibration = hit;
    summary.accuracy = Object.values(hit).reduce((s, h) => s + h[0]!, 0) / Math.max(1, Object.values(hit).reduce((s, h) => s + h[1]!, 0));
  } else {
    const tagCount: Record<string, number> = {};
    for (const p of byPair.values()) for (const t of p.tags) if (t.startsWith("other:")) tagCount[t] = (tagCount[t] ?? 0) + 1;
    summary.localTagCounts = tagCount;
  }
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 1));
  console.log(JSON.stringify(summary, null, 1));
  if (!existsSync(join(dir, "summary.json"))) throw new Error("no summary written");
} else {
  console.log("usage: calib | batches <config> | score calib|<config>");
}
