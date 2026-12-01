// SEARCH-ASSIST-HISTORY-01: train and measure the search head on a recorded
// hash split. Uses Home's authenticated local Stack embed path; no external
// service or household conversation data is read.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { stackFetch } from "@/lib/stack/stackFetch";
import { searchAssistPairText } from "@/lib/searchAssist/history";
import { parseSearchAssistManifest, type SearchAssistManifest } from "@/lib/searchAssist/weights";
import { buildFeatures, scoreHead } from "@/lib/searchAssist/score";
import { classWeights, createModel, logits, softmax, trainSoftmaxRegression } from "./multinomialHead";

type Category = "no_tool" | "recency" | "stable";
type Row = { id: string; category: Category; prompt: string; followUp?: boolean; priorUser?: string; priorAssistant?: string; split?: "tune" | "heldout" };
type EmbeddedRow = { row: Row; alone: number[]; pair: number[] };
const SEEDS = [0, 1, 2] as const;
const TARGET_FALSE_SEARCH_RATE = 0.02;
const ROOT = resolve(import.meta.dir, "../..");
const DATASET = join(ROOT, "scripts/bench/datasets/search-recency-04-labels.json");
const EXTRA = join(ROOT, "src/lib/searchAssist/__fixtures__/history-examples.json");
const OLD_WEIGHTS = join(ROOT, "src/lib/searchAssist/__fixtures__/weights-shipped.json");
const FIXTURE_DIR = join(ROOT, "src/lib/searchAssist/__fixtures__");
const OUT_DIR = resolve(process.env.SEARCH_ASSIST_OUT ?? join(ROOT, "../data-scratch/search-assist-history"));
const CACHE_PATH = join(OUT_DIR, "embeddings.json");
const OUTPUT_PATH = join(FIXTURE_DIR, "weights-history.json");
const LABELS: Category[] = ["no_tool", "recency", "stable"];
const INCIDENTS = [
  { id: "incident-search-it", prompt: "search it", exchange: { user: "What is Die Hard Dracula?", assistant: "I think it may be a film title, but I have not checked the details yet." } },
  { id: "incident-omg-search-it", prompt: "omg search it", exchange: { user: "What is Die Hard Dracula?", assistant: "It appears to be a horror film title, but I have not verified the details." } },
  { id: "incident-is-it-real", prompt: "is it real?", exchange: { user: "What is Die Hard Dracula?", assistant: "It appears to be a horror film title, but I have not verified the details." } },
  { id: "incident-wrong", prompt: "wrong", exchange: { user: "What is Die Hard Dracula?", assistant: "It appears to be a horror film title, but I have not verified the details." } },
  { id: "incident-standalone", prompt: "what is die hard dracula" },
  { id: "ordinary-thanks", prompt: "thanks", exchange: { user: "Tell me a joke about a sleepy cat.", assistant: "The cat slept through the mouse meeting and still got promoted to head of naps." } },
  { id: "ordinary-explained", prompt: "That makes sense, thanks for explaining." },
  { id: "ordinary-brainstorm", prompt: "Can you help me brainstorm dinner?" },
  { id: "ordinary-story", prompt: "Tell me a silly story about a dragon." },
  { id: "ordinary-appreciate", prompt: "I appreciate your help." },
  { id: "ordinary-fun", prompt: "Let's talk about something fun." },
] as const;

function loadRows(): Row[] {
  const base = (JSON.parse(readFileSync(DATASET, "utf8")) as { rows: Row[] }).rows;
  const extra = (JSON.parse(readFileSync(EXTRA, "utf8")) as { rows: Row[] }).rows;
  if (base.some((row) => row.split !== splitOf(row.id, 0))) throw new Error("The recorded source split no longer matches the SHA-256 id rule.");
  return [...base, ...extra.map((r) => ({ ...r, split: splitOf(r.id, 0) }))];
}

function splitOf(id: string, seed: number): "tune" | "heldout" {
  const key = seed === 0 ? id : `${seed}:${id}`;
  return Number(BigInt(`0x${createHash("sha256").update(key).digest("hex")}`) % 100n) < 60 ? "tune" : "heldout";
}

function pairInput(row: Row): string {
  return searchAssistPairText(row.followUp && row.priorUser && row.priorAssistant ? { user: row.priorUser, assistant: row.priorAssistant } : undefined, row.prompt);
}

async function embedAll(texts: string[]): Promise<Map<string, number[]>> {
  mkdirSync(OUT_DIR, { recursive: true });
  const cache: Record<string, number[]> = existsSync(CACHE_PATH) ? JSON.parse(readFileSync(CACHE_PATH, "utf8")) : {};
  const missing = [...new Set(texts)].filter((text) => !cache[text]);
  for (let i = 0; i < missing.length; i += 24) {
    const batch = missing.slice(i, i + 24);
    const response = await stackFetch("http://127.0.0.1:8770/v1/embeddings", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "embed", input: batch }),
    });
    if (!response.ok) throw new Error(`Local Stack embedding failed (${response.status}).`);
    const body = await response.json() as { model?: string; data: Array<{ index: number; embedding: number[] }> };
    const ordered = [...body.data].sort((a, b) => a.index - b.index);
    if (ordered.length !== batch.length || ordered.some((v) => !Array.isArray(v.embedding) || v.embedding.length !== 768)) throw new Error("Local Stack returned an unexpected embedding shape.");
    for (const item of ordered) cache[batch[item.index]!] = item.embedding;
  }
  writeFileSync(CACHE_PATH, JSON.stringify(cache));
  return new Map(texts.map((text) => [text, cache[text]!]));
}

function rowsWithVectors(rows: Row[], vectors: Map<string, number[]>): EmbeddedRow[] {
  return rows.map((row) => ({ row, alone: vectors.get(row.prompt)!, pair: vectors.get(pairInput(row))! }));
}

function vectorFor(row: EmbeddedRow, manifest: SearchAssistManifest): Float32Array {
  return Float32Array.from(buildFeatures({ alone: row.alone, pair: row.pair }, manifest)!);
}

function scoreModel(model: ReturnType<typeof createModel>, vector: Float32Array, classes: readonly string[]): number {
  return softmax(logits(model, vector))[classes.indexOf("recency")]!;
}

function precisionRecall(rows: readonly { y: boolean; p: number }[], threshold: number): { tp: number; fp: number; fn: number; precision: number; recall: number } {
  const fired = rows.filter((r) => r.p >= threshold);
  const tp = fired.filter((r) => r.y).length;
  const positives = rows.filter((r) => r.y).length;
  return { tp, fp: fired.length - tp, fn: positives - tp, precision: fired.length ? tp / fired.length : 0, recall: positives ? tp / positives : 0 };
}

function thresholdAtFalseSearchRate(groups: readonly (readonly { y: boolean; p: number }[])[], target: number): number {
  const candidates = [...new Set(groups.flatMap((rows) => rows.map((r) => r.p)))].sort((a, b) => a - b);
  return candidates.find((threshold) => groups.every((rows) => {
    const negatives = rows.filter((r) => !r.y).length;
    return rows.filter((r) => !r.y && r.p >= threshold).length / Math.max(negatives, 1) <= target;
  })) ?? 1;
}

function rng(seed: number): () => number {
  let value = seed >>> 0;
  return () => { value = (value + 0x6d2b79f5) | 0; let t = Math.imul(value ^ (value >>> 15), 1 | value); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function pairedIntervals(groups: Array<{ old: Array<{ y: boolean; p: number }>; fresh: Array<{ y: boolean; p: number }> }>, oldThreshold: number, newThreshold: number): Record<string, [number, number]> {
  const random = rng(71);
  const deltas: Record<string, number[]> = { precision: [], recall: [] };
  for (let b = 0; b < 2000; b++) {
    const oldSample: Array<{ y: boolean; p: number }> = [];
    const newSample: Array<{ y: boolean; p: number }> = [];
    for (const group of groups) for (let i = 0; i < group.old.length; i++) {
      const j = Math.floor(random() * group.old.length);
      oldSample.push(group.old[j]!);
      newSample.push(group.fresh[j]!);
    }
    const a = precisionRecall(oldSample, oldThreshold); const n = precisionRecall(newSample, newThreshold);
    deltas.precision!.push(n.precision - a.precision); deltas.recall!.push(n.recall - a.recall);
  }
  return Object.fromEntries(Object.entries(deltas).map(([name, values]) => {
    values.sort((a, b) => a - b);
    return [name, [values[Math.floor(values.length * 0.025)]!, values[Math.floor(values.length * 0.975)]!] as [number, number]];
  }));
}

function train(rows: EmbeddedRow[], manifest: SearchAssistManifest, seed: number) {
  const selected = rows.filter(({ row }) => splitOf(row.id, seed) === "tune");
  const y = selected.map(({ row }) => LABELS.indexOf(row.category));
  const X = selected.map((r) => vectorFor(r, manifest));
  const counts = LABELS.map((_, i) => y.filter((v) => v === i).length);
  const trained = trainSoftmaxRegression(X, y, classWeights(y, LABELS.length), LABELS.length, X[0]!.length, {
    epochs: 1800, batchSize: 24, learningRate: 0.12, l2: 0.001, patience: 180, seed: 71 + seed,
  });
  return { ...trained, counts };
}

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Usage: bun run scripts/train/searchAssistHistoryHead.ts [--write]\nMeasures the old head against three held-out repeats; --write also saves the trained fixture weights and test vectors.");
    return;
  }
  const rows = loadRows();
  const texts = [
    ...rows.flatMap((row) => [row.prompt, pairInput(row)]),
    ...INCIDENTS.flatMap((row) => [row.prompt, searchAssistPairText("exchange" in row ? row.exchange : undefined, row.prompt)]),
  ];
  const vectors = await embedAll(texts);
  const embedded = rowsWithVectors(rows, vectors);
  const old = parseSearchAssistManifest(JSON.parse(readFileSync(OLD_WEIGHTS, "utf8")));
  const repeats: Array<{ seed: number; nTune: number; nHeld: number; old: ReturnType<typeof precisionRecall>; fresh: ReturnType<typeof precisionRecall>; oldRows: Array<{ y: boolean; p: number }>; newRows: Array<{ y: boolean; p: number }> }> = [];
  let freshThreshold = 1.01;
  let finalModel: ReturnType<typeof createModel> | undefined;
  for (const seed of SEEDS) {
    const held = embedded.filter(({ row }) => splitOf(row.id, seed) === "heldout");
    const fit = train(embedded, old, seed);
    const model = fit.model;
    const oldRows = held.map((r) => ({ y: r.row.category === "recency", p: scoreHead(buildFeatures({ alone: r.alone }, old)!, old, "websearch").p }));
    const newRows = held.map((r) => ({ y: r.row.category === "recency", p: scoreModel(model, vectorFor(r, old), old.classes) }));
    if (seed === 0) finalModel = model;
    repeats.push({ seed, nTune: embedded.length - held.length, nHeld: held.length, old: precisionRecall(oldRows, old.thresholds.websearch!.value!), fresh: { tp: 0, fp: 0, fn: 0, precision: 0, recall: 0 }, oldRows, newRows });
  }
  freshThreshold = thresholdAtFalseSearchRate(repeats.map((r) => r.newRows), TARGET_FALSE_SEARCH_RATE);
  for (const repeat of repeats) repeat.fresh = precisionRecall(repeat.newRows, freshThreshold);
  const overallOldRows = repeats.flatMap((r) => r.oldRows);
  const overallNewRows = repeats.flatMap((r) => r.newRows);
  const oldMetrics = precisionRecall(overallOldRows, old.thresholds.websearch!.value!);
  const newMetrics = precisionRecall(overallNewRows, freshThreshold);
  const incidentScores = INCIDENTS.map((row) => {
    const alone = vectors.get(row.prompt)!;
    const pair = vectors.get(searchAssistPairText("exchange" in row ? row.exchange : undefined, row.prompt))!;
    const oldScore = scoreHead(buildFeatures({ alone }, old)!, old, "websearch");
    const newScore = finalModel ? scoreModel(finalModel, Float32Array.from(buildFeatures({ alone, pair }, old)!), old.classes) : null;
    return { id: row.id, prompt: row.prompt, oldP: Number(oldScore.p.toFixed(6)), oldOver: oldScore.over, ...(newScore === null ? {} : { newP: Number(newScore.toFixed(6)), newOver: newScore >= freshThreshold }) };
  });
  const report = {
    dataset: "search-recency-04-labels.json + search-assist-history-1",
    searchStandIn: "recency = needs fresh web search; stable and no_tool = no search",
    split: "SHA-256 id split, 60% tune / 40% held-out; seeds 0, 1, 2; tune only for fitting; held-out predictions only for the new threshold",
    thresholdRule: "lowest common held-out threshold with stable+no_tool false-search rate <= 2% in each repeat",
    rows: rows.length,
    repeats: repeats.map(({ seed, nTune, nHeld, old: oldMetric, fresh }) => ({ seed, nTune, nHeld, old: oldMetric, fresh })),
    oldThreshold: old.thresholds.websearch!.value,
    newThreshold: Number(freshThreshold.toFixed(6)),
    oldHeldOut: oldMetrics,
    newHeldOut: newMetrics,
    paired95Delta: pairedIntervals(repeats.map((r) => ({ old: r.oldRows, fresh: r.newRows })), old.thresholds.websearch!.value!, freshThreshold),
    incidentScores,
    embedModel: "Stack embed role; 768 dimensions; current message and formatted previous exchange",
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, "RESULTS.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  if (!process.argv.includes("--write")) return;
  if (!finalModel) throw new Error("No seed-0 model was trained.");
  const width = finalModel.dim;
  const weights = {
    embed: { model: old.embed.model, dims: old.embed.dims, preprocess: old.embed.preprocess, prefix: "" },
    features: "concat",
    classes: LABELS,
    coef: LABELS.map((_, c) => Array.from({ length: width }, (_, d) => Number(finalModel!.W[c * width + d]!.toFixed(7)))),
    intercept: LABELS.map((_, c) => Number(finalModel!.b[c]!.toFixed(7))),
    thresholds: { websearch: { class: "recency", value: Number(freshThreshold.toFixed(6)) } },
    label_spec_version: "search-assist-history-1",
    dataset_sha256: createHash("sha256").update(JSON.stringify(rows.map((r) => [r.id, r.category, pairInput(r)]))).digest("hex"),
    bench_record: `Search-assist history head; ${rows.length} labeled rows; SHA-256 id split 60/40, three repeats; held-out false-search target ${TARGET_FALSE_SEARCH_RATE}; threshold ${freshThreshold.toFixed(6)}; see data-scratch/search-assist-history/RESULTS.json`,
  };
  parseSearchAssistManifest(weights);
  const serialized = `${JSON.stringify(weights)}\n`;
  writeFileSync(OUTPUT_PATH, serialized);
  const focused = ["history-recency-die-hard-search-01", "history-recency-die-hard-wrong-01", "history-no-tool-thanks"].map((id) => {
    const row = embedded.find((v) => v.row.id === id)!;
    return { id, alone: row.alone, pair: row.pair };
  });
  writeFileSync(join(FIXTURE_DIR, "history-score-vectors.json"), `${JSON.stringify({ note: "Frozen local Stack embeddings for unit tests; synthetic text only.", rows: focused })}\n`);
  console.log(`wrote ${OUTPUT_PATH} (sha256 ${createHash("sha256").update(serialized).digest("hex")})`);
}

await main();
