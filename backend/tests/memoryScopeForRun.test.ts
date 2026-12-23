// COMP-06: memoryScopeForRun() is the only place that decides which memories a
// background run (scheduled turn, errand, watch, brief, system task) reads: its
// own companion's, plus the shared household and person memories, never
// another companion's. A run with no companion reads the shared records only.
import { describe, expect, test, beforeEach } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { conversations } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople, type BenchPeople } from "../scripts/bench/conversationRunner";
import { createConversation, logTurn } from "@/lib/conversationHistory";
import { remember, recall, list, embedMemoryRecordSafely } from "@/lib/memory";
import { recallEpisodes } from "@/lib/episodes";
import { buildProfileCard } from "@/lib/memoryProfile";
import { memoryScopeForRun, BACKGROUND_RUN_KINDS, type RunKind } from "@/lib/memoryScope";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";
import type { TurnState } from "@/lib/turnMachine/contract";
import "@/lib/talent/life";

const A = "lively-adult";
const B = "rivet";
const SAFE = { flagged: false, categories: [], action: "allow" as const, notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() };
const TEXT = { aPrivate: "Nova keeps a blue kite on the shelf", bPrivate: "Rivet keeps a red boat in the yard", shared: "The household keeps a spare key in the lockbox", personOnly: "Sage drinks green tea every morning", aBound: "Sage told Nova about the kite festival", bBound: "Sage told Rivet about the boat race" };

let people: BenchPeople;
const ids: Record<keyof typeof TEXT, string> = {} as never;

beforeEach(() => { resetDb(); useDefaultScriptedStack(); people = createBenchPeople(); });

function turnIn(conversationId: string, user: string): string {
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  logTurn(people.owner, "chat", user, { reply: { text: "Noted." }, source: "model", safety: SAFE, conversation_id: conversationId, turn_id: turnId });
  return turnId;
}

async function seed(key: keyof typeof TEXT, input: Record<string, unknown>): Promise<void> {
  const made = remember(people.owner, { text: TEXT[key], category: "fact", tier: "durable", importance: 0.9, pinned: true, ...input } as Parameters<typeof remember>[1]);
  if (!made.ok) throw new Error(`setup failed: ${made.error}`);
  await embedMemoryRecordSafely(made.value.id, TEXT[key]);
  ids[key] = made.value.id;
}

async function seedAll(): Promise<{ chatA: string; chatB: string }> {
  const a = createConversation(people.owner, { companionId: A });
  const b = createConversation(people.owner, { companionId: B });
  if (!a.ok || !b.ok) throw new Error("setup failed");
  await seed("aPrivate", { scope: "companion", companion_id: A, source: "talent.life.test" });
  await seed("bPrivate", { scope: "companion", companion_id: B, source: "talent.life.test" });
  await seed("shared", { scope: "household", source: "test" });
  await seed("personOnly", { scope: "person", person: people.owner.id, source: "test" });
  await seed("aBound", { scope: "person", person: people.owner.id, source: turnIn(a.value.id, "kite festival") });
  await seed("bBound", { scope: "person", person: people.owner.id, source: turnIn(b.value.id, "boat race") });
  return { chatA: a.value.id, chatB: b.value.id };
}

const QUERY = "kite boat key tea festival race shelf yard lockbox morning";
function seen(companionId: string | null, kind: RunKind = "scheduled"): Set<string> {
  const scope = memoryScopeForRun({ personId: people.owner.id, companionId, kind });
  const recalled = recall(people.owner, QUERY, { runScope: scope, selfOnly: true, bumpUsage: false }).map((m) => m.record.id);
  const listed = list(people.owner, { runScope: scope, selfOnly: true, scopes: ["companion", "household", "person"] }).map((r) => r.id);
  expect(new Set(recalled).size === recalled.length).toBe(true);
  return new Set([...recalled, ...listed]);
}

describe("memoryScopeForRun: the table", () => {
  const rows: Array<[string, string | null, Array<keyof typeof TEXT>, Array<keyof typeof TEXT>]> = [
    ["companion A run", A, ["aPrivate", "aBound", "shared", "personOnly"], ["bPrivate", "bBound"]],
    ["companion B run", B, ["bPrivate", "bBound", "shared", "personOnly"], ["aPrivate", "aBound"]],
    ["null companion run", null, ["shared", "personOnly"], ["aPrivate", "bPrivate", "aBound", "bBound"]],
  ];
  for (const kind of BACKGROUND_RUN_KINDS) {
    for (const [label, companionId, allowed, denied] of rows) {
      test(`${kind}: ${label}`, async () => {
        await seedAll();
        const got = seen(companionId, kind);
        for (const key of allowed) expect(got.has(ids[key])).toBe(true);
        for (const key of denied) expect(got.has(ids[key])).toBe(false);
      });
    }
  }

  test("a foreground chat scope keeps the existing behavior (no strict cut of companion-scope rows)", async () => {
    await seedAll();
    const scope = memoryScopeForRun({ personId: people.owner.id, companionId: null, kind: "chat" });
    expect(scope.strict).toBe(false);
    const got = new Set(list(people.owner, { runScope: scope, selfOnly: true, scopes: ["companion", "household", "person"] }).map((r) => r.id));
    expect(got.has(ids.aPrivate) && got.has(ids.bPrivate)).toBe(true);
  });

  test("the profile card of a run never carries another companion's person facts", async () => {
    const { chatA, chatB } = await seedAll();
    expect(chatA).not.toBe(chatB);
    for (const key of ["aBound", "bBound"] as const) db.update(conversations).set({ updatedAt: new Date().toISOString() }).where(eq(conversations.id, chatA)).run();
    const card = buildProfileCard({ id: people.owner.id, displayName: "Sage" }, new Date(), { runScope: memoryScopeForRun({ personId: people.owner.id, companionId: A, kind: "scheduled" }) });
    expect(card.lines.some((line) => line.text.includes("Rivet"))).toBe(false);
  });
});

describe("memoryScopeForRun: a run for companion A never gets companion B's private facts", () => {
  test("through recall, even when the query is B's own text", async () => {
    await seedAll();
    const scope = memoryScopeForRun({ personId: people.owner.id, companionId: A, kind: "errand" });
    const found = recall(people.owner, TEXT.bPrivate, { runScope: scope, selfOnly: true, bumpUsage: false });
    expect(found.map((m) => m.record.id)).not.toContain(ids.bPrivate);
    expect(found.map((m) => m.record.id)).not.toContain(ids.bBound);
  });

  test("through episode recall", async () => {
    const { chatA, chatB } = await seedAll();
    turnIn(chatA, "the zebra picnic was lovely");
    turnIn(chatB, "the zebra regatta was lovely");
    const run = (companionId: string | null) => recallEpisodes(people.owner, "zebra", undefined, { runScope: memoryScopeForRun({ personId: people.owner.id, companionId, kind: "scheduled" }), sides: "user", limit: 10 }).map((m) => m.episode.text);
    const forA = run(A);
    expect(forA.some((t) => t.includes("picnic"))).toBe(true);
    expect(forA.some((t) => t.includes("regatta"))).toBe(false);
    expect(run(null).some((t) => t.includes("picnic") || t.includes("regatta"))).toBe(false);
  });

  test("through the context step of an unattended turn, including the conversation summary", async () => {
    const { chatA, chatB } = await seedAll();
    db.update(conversations).set({ summary: "SECRET-B-SUMMARY the boat race plans", summaryThroughTurn: "1" }).where(eq(conversations.id, chatB)).run();
    const state = withTurnDefaults({ actor: people.owner, surface: "chat", conversationId: chatA, background: { grants: () => [], taskId: "t1" } } as unknown as TurnState);
    const { output } = await contextNode(state, { utterance: "tell me about the kite, the red boat and the key" }, new AbortController().signal);
    const text = output.items.map((item) => item.text).join("\n");
    expect(text).toContain(TEXT.aPrivate);
    expect(text).not.toContain("red boat in the yard");
    expect(text).not.toContain("SECRET-B-SUMMARY");
    expect(text).not.toContain(TEXT.bBound);
  });

  test("a scheduled run with no companion reads the shared records only", async () => {
    await seedAll();
    const bare = createConversation(people.owner, { companionId: null });
    if (!bare.ok) throw new Error("setup failed");
    const state = withTurnDefaults({ actor: people.owner, surface: "chat", conversationId: bare.value.id, background: { grants: () => [], taskId: "t2" } } as unknown as TurnState);
    const { output } = await contextNode(state, { utterance: "tell me about the kite, the red boat, the key and the tea" }, new AbortController().signal);
    const text = output.items.map((item) => item.text).join("\n");
    expect(text).not.toContain(TEXT.aPrivate);
    expect(text).not.toContain(TEXT.bPrivate);
    expect(text).toContain(TEXT.shared);
  });
});

describe("memoryScopeForRun: the audit", () => {
  const SRC = join(import.meta.dir, "..", "src");
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? files(path) : path.endsWith(".ts") ? [path] : []; });
  const read = (rel: string): string => readFileSync(join(SRC, rel), "utf8");

  test("every memory read in a background call site carries the run scope", () => {
    const call = /(?<![.\w])(recall|recallEpisodes|buildProfileCard|listMemory|list)\(/;
    for (const rel of ["lib/errands/errand.ts", "lib/talent/brief.ts", "lib/turnMachine/nodes/context.ts"]) {
      const source = read(rel);
      expect(source).toContain("memoryScopeForRun");
      const offenders = source.split("\n")
        .map((line, i) => ({ line, n: i + 1 }))
        .filter(({ line }) => call.test(line.split("//")[0]!) && !/^\s*(\*|\/\*)/.test(line) && !/^\s*(export )?(async )?function /.test(line) && !/^import /.test(line))
        .filter(({ line }) => !line.includes("runScope") && !line.includes("run-scope-ok") && !line.includes("recallOpts("));
      expect(offenders.map(({ n, line }) => `${rel}:${n}: ${line.trim()}`)).toEqual([]);
    }
  });

  test("viewerCompanionId is decided only inside the memory modules, never at a call site", () => {
    const allowed = new Set(["lib/memory.ts", "lib/episodes.ts", "lib/memoryProfile.ts", "lib/memoryScope.ts", "lib/memoryJudge.ts"]);
    const hits = files(SRC).map((p) => p.slice(SRC.length + 1)).filter((rel) => !allowed.has(rel)).filter((rel) => /viewerCompanionId/.test(readFileSync(join(SRC, rel), "utf8")));
    expect(hits).toEqual([]);
  });
});
