// T3: memory recall's keyword leg (lib/memoryLexical.ts). A row that shares
// one exact, rare term with the question must survive the cosine floor,
// because a product name, a model number or a nickname is real evidence
// even when a long sentence dilutes the vector score. Four things keep it
// honest: the term has to be rare across the rows in hand, a shared entity
// name alone never admits a row (MEM-AUDIT-03), at most two rows per call
// come in this way, and nothing crosses the read gate to do it.
import { describe, expect, test, beforeEach } from "bun:test";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { recall, remember, embedQueryForRecall, embedMemoryRecordSafely, type QueryVector, type RecallOptions, type RecallMatch, type RememberInput } from "@/lib/memory";
import { rareTermMatches } from "@/lib/memoryLexical";
import { tokenize } from "@/lib/text";
import { injectVector } from "./fixtures/injectVector";
import { TestClient } from "./client";
import type { PersonRow } from "@/types";

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
});

/** Household rows whose only job is to give the keyword rule a real corpus
 * to measure rarity against: a zero vector scores cosine 0 and never
 * clears any floor, so these rows are never candidates, only context. */
const FODDER = [
  "the kitchen window frame sticks again after the rain",
  "grandfather clock chimes hourly beside the entrance hall",
  "the laundry room breaker trips when the dryer runs",
  "autumn leaves block the gutter above the garage door",
  "the mailbox near the gate needs a new brass hinge",
  ...Array.from({ length: 20 }, (_, i) => `filler household note number ${i + 1} about routine upkeep`),
];

async function setupHousehold(): Promise<{ ownerRow: PersonRow; childRow: PersonRow }> {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const created = await owner.post("/api/people", { displayName: "Bramble", role: "child" });
  const child = (await created.json()) as { id: string };
  const childClient = new TestClient();
  await childClient.post("/api/auth/select", { personId: child.id });
  const ownerRow = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const childRow = db.select().from(people).where(eq(people.displayName, "Bramble")).get()!;
  const space = await probe("household filler probe");
  for (const text of FODDER) await save(ownerRow, text, space, 0);
  return { ownerRow, childRow };
}

/** The stub embedding's own vector for one question, with the text it was
 * made from: the real pair recall() scores against. */
interface Probe {
  text: string;
  vector: QueryVector;
}

async function probe(text: string): Promise<Probe> {
  const vector = await embedQueryForRecall(text);
  if (!vector) throw new Error("the scripted embedder is unavailable");
  return { text, vector };
}

/** A stored vector whose cosine against `q` is exactly `cosine`: `cosine`
 * of the way along the query's own direction, the rest along a unit vector
 * perpendicular to it. Exact numbers beat whatever the bag-of-words stub
 * happens to hand back for a given pair of sentences; 0 means the zero
 * vector, which scores 0 against everything. */
function atCosine(q: QueryVector, cosine: number): number[] {
  const a = Array.from(q.vector);
  if (cosine === 0) return new Array<number>(q.dims).fill(0);
  const norm = Math.sqrt(a.reduce((sum, x) => sum + x * x, 0)) || 1;
  const u = a.map((x) => x / norm);
  let pivot = 0;
  for (let i = 1; i < u.length; i++) if (Math.abs(u[i]!) > Math.abs(u[pivot]!)) pivot = i;
  // Gram-Schmidt: the basis vector at `pivot` minus its own projection on
  // the query direction, then normalized.
  const perp = u.map((x, i) => (i === pivot ? 1 - u[pivot]! * u[pivot]! : -u[pivot]! * x));
  const perpNorm = Math.sqrt(perp.reduce((sum, x) => sum + x * x, 0)) || 1;
  const sin = Math.sqrt(Math.max(0, 1 - cosine * cosine));
  return u.map((x, i) => cosine * x + (sin * perp[i]!) / perpNorm);
}

/** One stored fact whose vector sits at exactly `cosine` from `q`. */
async function save(actor: PersonRow, text: string, q: Probe, cosine: number, over: Partial<RememberInput> = {}): Promise<string> {
  const made = remember(actor, { text, category: "fact", tier: "durable", scope: "household", source: "test", importance: 0.5, ...over });
  if (!made.ok) throw new Error("setup failed");
  // Awaited so the write's own embed cannot land its vector over this one.
  await embedMemoryRecordSafely(made.value.id, text);
  injectVector(made.value.id, atCosine(q.vector, cosine), q.vector.space, q.vector.preprocess);
  return made.value.id;
}

async function run(actor: PersonRow, q: Probe, opts: RecallOptions = {}): Promise<RecallMatch[]> {
  return recall(actor, q.text, { bumpUsage: false, queryVector: q.vector, ...opts });
}

describe("rareTermMatches (the pure keyword rule)", () => {
  test("a shared term counts only when it is long enough, unignored and rare", () => {
    const rows = [
      { id: "a", words: tokenize("the kettlebone teacup sits on the shelf") },
      { id: "b", words: tokenize("kettlebone stock simmers slowly") },
      { id: "c", words: tokenize("nothing related happens here today") },
      { id: "d", words: tokenize("a ceramic mug for the counter") },
      { id: "e", words: tokenize("an unrelated ledger of weekly errands") },
      { id: "f", words: tokenize("the pantry holds flour and plain pasta") },
      ...Array.from({ length: 14 }, (_, i) => ({ id: `pad${i}`, words: tokenize(`filler household note number ${i} about routine upkeep`) })),
    ];
    const hits = rareTermMatches(tokenize("where is the kettlebone teacup"), rows, new Set<string>());
    // "kettlebone" sits in 2 of the 6 rows and "teacup" in 1, both inside
    // the max(2, 10 percent) ceiling of the 20 rows, so both rows naming them match.
    expect(hits.get("a")).toBe(2);
    expect(hits.get("b")).toBe(1);
    expect(hits.has("c")).toBe(false);
    // A three-character coincidence is not an exact rare term.
    expect(rareTermMatches(tokenize("rinse the mug carefully"), rows, new Set<string>()).size).toBe(0);
    // Ignored words (an entity name the query carried) match nothing.
    expect(rareTermMatches(tokenize("where is the kettlebone teacup"), rows, new Set(["kettlebone", "teacup"])).size).toBe(0);
    // A corpus no bigger than the ceiling measures nothing: every shared
    // term would clear it, which is plain keyword overlap again.
    expect(rareTermMatches(tokenize("kettlebone"), rows.slice(0, 2), new Set<string>()).size).toBe(0);
  });
});

describe("recall() keyword leg (T3)", () => {
  test("a long fact sharing one rare exact term comes back under the floor, marked lexical", async () => {
    const { ownerRow } = await setupHousehold();
    const q = await probe("who ordered the hydronic replacement part last spring");
    // The stub's calibrated durable floor is 0.37 (memory.ts); 0.20 sits
    // under it, so cosine alone drops this row and nothing else does.
    const target = await save(ownerRow, "the workshop shelf holds the whole spare hydronic pump impeller assembly from the old boiler room rebuild", q, 0.3);
    const hit = (await run(ownerRow, q)).find((m) => m.record.id === target);
    expect(hit).toBeDefined();
    expect(hit?.lexical).toBe(true);
    expect(hit?.forceInclude).toBeFalsy();
  });

  test("a shared common word brings nothing new", async () => {
    const { ownerRow } = await setupHousehold();
    const q = await probe("how does the garden look today");
    // "garden" sits in every one of these rows, so it is not a rare term.
    const gardenIds: string[] = [];
    for (const text of [
      "the garden shed needs a new hinge bolt before the frost arrives",
      "every garden bed along the fence got fresh mulch last weekend",
      "the garden hose connector leaks at the outdoor spigot",
      "grandmother keeps her garden gloves beside the kitchen drawer",
      "the garden calendar says plant garlic around november",
    ]) gardenIds.push(await save(ownerRow, text, q, 0.2));
    const unrelated = await save(ownerRow, "a completely unrelated note about renewing the car registration paperwork", q, 0.3);
    const ids = (await run(ownerRow, q)).map((m) => m.record.id);
    expect(ids).not.toContain(unrelated);
    for (const id of gardenIds) expect(ids).not.toContain(id);
  });

  test("sharing only a person's name brings nothing new (MEM-AUDIT-03)", async () => {
    const { ownerRow } = await setupHousehold();
    const q = await probe("did Wren mention the ferry schedule");
    // An entity record makes "Wren" a known name, so it lands in the
    // ignore set the keyword rule is handed.
    const entity = remember(ownerRow, { record_kind: "entity", text: "Wren: a household member", category: "relationship", tier: "durable", scope: "household", source: "test", importance: 0.3 });
    if (!entity.ok) throw new Error("setup failed");
    await embedMemoryRecordSafely(entity.value.id, entity.value.text);
    injectVector(entity.value.id, new Array<number>(q.vector.dims).fill(0), q.vector.space, q.vector.preprocess);
    const fact = await save(ownerRow, "Wren keeps a jar of sea glass on the windowsill above the kitchen sink", q, 0.2);
    const ids = (await run(ownerRow, q)).map((m) => m.record.id);
    expect(ids).not.toContain(fact);
  });

  test("a store under 20 rows has no rare term: one everyday word admits nothing (memory-r2 D4)", async () => {
    // A small store, like the dev hub's three rows: no filler.
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const ownerRow = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const q = await probe("is the neighbor's daughter old enough to babysit at thirteen");
    const allergy = await save(ownerRow, "Nova, Sage's daughter, is allergic to peanuts and babysitting is not allowed", q, 0.3);
    expect((await run(ownerRow, q)).map((m) => m.record.id)).not.toContain(allergy);
  });

  test("a keyword row below the entity bar is not admitted even in a big store (memory-r2 D4)", async () => {
    const { ownerRow } = await setupHousehold();
    const q = await probe("what time does the hardware store close tonight");
    const stray = await save(ownerRow, "Sage's sister Iris works at a book store in Portland and is going through a divorce", q, 0.02);
    expect((await run(ownerRow, q)).map((m) => m.record.id)).not.toContain(stray);
  });

  test("the two keyword slots go to the best rows, not the first in table order (memory-r2 D5)", async () => {
    const { ownerRow } = await setupHousehold();
    const q = await probe("marlin periwinkle alternator belts matter");
    const stray1 = await save(ownerRow, "an old marlin lure hangs above the workbench in the boathouse", q, 0.26);
    const stray2 = await save(ownerRow, "the periwinkle curtain fabric came from the market stall", q, 0.27);
    const best1 = await save(ownerRow, "the marlin periwinkle paint cans sit on the garage shelf", q, 0.33);
    const best2 = await save(ownerRow, "a spare alternator belt for the marlin trailer lives in the shed", q, 0.34);
    const lexicalIds = (await run(ownerRow, q)).filter((m) => m.lexical).map((m) => m.record.id).sort();
    expect(lexicalIds).toEqual([best1, best2].sort());
    expect(lexicalIds).not.toContain(stray1);
    expect(lexicalIds).not.toContain(stray2);
  });

  test("an unrelated question recalls nothing at all", async () => {
    const { ownerRow } = await setupHousehold();
    const q = await probe("how long does the ferry crossing take");
    const fact = await save(ownerRow, "the upstairs hallway rug was replaced with a woven jute runner", q, 0.05);
    const matches = await run(ownerRow, q);
    expect(matches.map((m) => m.record.id)).not.toContain(fact);
    expect(matches.length).toBe(0);
  });

  test("at most two rows are admitted by the keyword rule in one call", async () => {
    const { ownerRow } = await setupHousehold();
    const q = await probe("marlin periwinkle alternator belts matter");
    const ids = [
      await save(ownerRow, "an old marlin lure hangs above the workbench in the boathouse", q, 0.3),
      await save(ownerRow, "the periwinkle curtain fabric came from the market stall", q, 0.3),
      await save(ownerRow, "a spare alternator belt fits the generator behind the garage", q, 0.3),
    ];
    const matches = await run(ownerRow, q);
    const lexicalIds = matches.filter((m) => m.lexical).map((m) => m.record.id);
    expect(lexicalIds.length).toBe(2);
    for (const id of lexicalIds) expect(ids).toContain(id);
  });

  test("the keyword leg never hands over a row the actor may not read", async () => {
    const { ownerRow, childRow } = await setupHousehold();
    const q = await probe("who appraised the marlin mount");
    // An adult_only household fact a child may not read, and the child's
    // own person-scope fact, both reachable by the same rare term.
    const adultOnly = await save(ownerRow, "the marlin mount was booked through a quiet appraiser downtown", q, 0.3, { child_disclosure: "adult_only" });
    const childOwn = await save(ownerRow, "bramble drew a marlin for the school art board", q, 0.3, { scope: "person", person: childRow.id });

    const childMatches = await run(childRow, q, { selfOnly: true });
    const childIds = childMatches.map((m) => m.record.id);
    expect(childIds).not.toContain(adultOnly);
    expect(childIds).toContain(childOwn);
    expect(childMatches.find((m) => m.record.id === childOwn)?.lexical).toBe(true);

    // selfOnly: the child's person-scope row is another person's row for
    // the owner, and it stays out even though the rare term names it.
    const ownerIds = (await run(ownerRow, q, { selfOnly: true })).map((m) => m.record.id);
    expect(ownerIds).not.toContain(childOwn);
  });
});
