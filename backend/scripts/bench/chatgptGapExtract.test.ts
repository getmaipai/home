import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  activePath, buildTurns, extract, formatStats, readExportDir, RULES, stripCitations, writeOutputs,
  type Rule, type TurnRecord,
} from "./chatgptGapExtract";

const PERSONAS = ["alfred", "astro", "atlas", "bramble", "bruno", "clover", "cosmo", "daisy", "ember", "indigo", "iris"];
const T2026 = Date.UTC(2026, 2, 10) / 1000;
const T2025_EARLY = Date.UTC(2025, 0, 10) / 1000;
const T2025_LATE = Date.UTC(2025, 7, 10) / 1000;
const GOOD_ANSWER = "Sorting by suit first and then by rank keeps every group together and easy to scan.";

type Extra = Record<string, unknown>;
interface Spec {
  user: string;
  answer?: string;
  time?: number;
  userContentType?: string;
  userParts?: unknown[];
  userMeta?: Extra;
  answerMeta?: Extra;
  /** Tool messages that sit between the user message and the answer. */
  tools?: { name?: string; recipient?: string; contentType?: string; meta?: Extra }[];
}
interface ConvOpts { id: string; template?: string | null; memoryScope?: string; rootParent?: string | null; createTime?: number }

function msg(role: string, parts: unknown[], time: number, extra: Extra = {}): Extra {
  return { author: { role, name: null }, create_time: time, content: { content_type: "text", parts }, metadata: {}, recipient: "all", ...extra };
}

function makeConv(opts: ConvOpts, specs: Spec[]): Record<string, unknown> {
  const mapping: Record<string, unknown> = {};
  let parent: string | null = opts.rootParent === undefined ? "root" : opts.rootParent;
  if (parent === "root") mapping.root = { id: "root", parent: null, message: null, children: [] };
  let n = 0;
  const add = (message: Extra): string => {
    const id = `${opts.id}-n${n++}`;
    mapping[id] = { id, parent, message, children: [] };
    parent = id;
    return id;
  };
  for (const s of specs) {
    const time = s.time ?? T2026;
    add(msg("user", s.userParts ?? [s.user], time, {
      content: { content_type: s.userContentType ?? "text", parts: s.userParts ?? [s.user] },
      metadata: s.userMeta ?? {},
    }));
    for (const t of s.tools ?? []) {
      add({
        author: { role: "tool", name: t.name ?? null }, create_time: time, recipient: t.recipient ?? "all",
        content: { content_type: t.contentType ?? "text", parts: ["tool output"] }, metadata: t.meta ?? {},
      });
    }
    add(msg("assistant", [s.answer ?? GOOD_ANSWER], time, { metadata: { model_slug: "gpt-5", ...(s.answerMeta ?? {}) } }));
  }
  return {
    id: opts.id, current_node: parent, mapping, default_model_slug: "gpt-5", memory_scope: opts.memoryScope ?? "global_enabled",
    conversation_template_id: opts.template ?? null, create_time: opts.createTime ?? T2026,
  };
}

const one = (spec: Spec, opts: Partial<ConvOpts> = {}): TurnRecord[] => buildTurns(makeConv({ id: "alfred", ...opts }, [spec]) as never);

describe("active path", () => {
  test("follows current_node and ignores a branch that is not current", () => {
    const mapping = {
      root: { id: "root", parent: null, message: null },
      u1: { id: "u1", parent: "root", message: msg("user", ["First question about gardens"], T2026) },
      a1: { id: "a1", parent: "u1", message: msg("assistant", [GOOD_ANSWER], T2026) },
      u2a: { id: "u2a", parent: "a1", message: msg("user", ["BRANCHONLY question"], T2026) },
      a2a: { id: "a2a", parent: "u2a", message: msg("assistant", ["BRANCHONLY answer that is long enough to count"], T2026) },
      u2b: { id: "u2b", parent: "a1", message: msg("user", ["Second question about hedges"], T2026) },
      a2b: { id: "a2b", parent: "u2b", message: msg("assistant", ["Trim hedges twice a year, in late spring and early autumn."], T2026) },
    };
    const conv = { id: "astro", mapping, current_node: "a2b", create_time: T2026 };
    expect(activePath(conv).nodes.map((n) => n.id)).toEqual(["root", "u1", "a1", "u2b", "a2b"]);
    const turns = buildTurns(conv);
    expect(turns).toHaveLength(2);
    expect(turns[1]!.target).toBe("Second question about hedges");
    expect(turns[1]!.context.map((c) => c.role)).toEqual(["user", "assistant"]);
    expect(JSON.stringify(turns)).not.toContain("BRANCHONLY");
  });

  test("a cycle or a missing parent ends the walk", () => {
    const loop = { id: "bramble", current_node: "a", mapping: { a: { id: "a", parent: "b" }, b: { id: "b", parent: "a" } } };
    expect(activePath(loop).nodes).toHaveLength(2);
    const gone = { id: "bruno", current_node: "a", mapping: { a: { id: "a", parent: "missing" } } };
    expect(activePath(gone).truncated).toBe(true);
  });

  test("citation markers are stripped from text", () => {
    expect(stripCitations("Plants need light\ue200cite\ue202turn0search0\ue201 and water.")).toBe("Plants need light and water.");
    expect(stripCitations("Plants need light【4†source】.")).toBe("Plants need light.");
  });
});

describe("fair test filter", () => {
  test("a clean turn keeps", () => {
    const [turn] = one({ user: "How do I sort a list of cards by suit?" });
    expect(turn!.reasons).toEqual([]);
    expect(turn!.year).toBe(2026);
  });

  // Each case: [rule, a turn that must drop for it, built from one spec/options pair].
  const dropCases: [Rule, () => TurnRecord[]][] = [
    ["project_chat", () => one({ user: "How do I sort a list of cards?" }, { template: "g-p-clover" })],
    ["custom_gpt", () => one({ user: "How do I sort a list of cards?" }, { template: "g-cosmo" })],
    ["web_or_product_search", () => one({ user: "How do I sort a list of cards?", tools: [{ name: "web.run", recipient: "web.run" }] })],
    ["earlier_context_missing", () => one({ user: "How do I sort a list of cards?" }, { rootParent: "deleted-parent" })],
    ["image_upload", () => one({ user: "What is in this picture?", userContentType: "multimodal_text", userParts: ["What is in this picture?", { content_type: "image_asset_pointer", asset_pointer: "file-service://x" }] })],
    ["no_answer_or_short", () => one({ user: "How do I sort a list of cards?", answer: "Sure." })],
    ["time_sensitive_wording", () => one({ user: "What is the weather like in a coastal town?" })],
    ["voice", () => one({ user: "How do I sort a list of cards?", userContentType: "multimodal_text", userParts: ["How do I sort a list of cards?", { content_type: "audio_transcription", text: "hi" }] })],
    ["code_interpreter", () => one({ user: "How do I sort a list of cards?", tools: [{ recipient: "python" }] })],
    ["file_attachment", () => one({ user: "How do I sort a list of cards?", userMeta: { attachments: [{ id: "file-1", name: "cards.csv" }] } })],
    ["citation", () => one({ user: "How do I sort a list of cards?", answerMeta: { content_references: [{ type: "image_group" }] } })],
    ["memory_cited", () => one({ user: "How do I sort a list of cards?", answer: "As you know, you prefer to sort cards by suit, so start there and then rank them." })],
    ["image_generation", () => one({ user: "Draw a card deck", tools: [{ name: "dalle.text2im", recipient: "dalle.text2im" }] })],
    ["widget_answer", () => one({ user: "How do I sort a list of cards?", tools: [{ name: "canmore.create_textdoc" }] })],
    ["tiny_first_turn", () => one({ user: "hi" })],
    ["huge_paste", () => one({ user: "card ".repeat(3000) })],
    ["non_latin", () => one({ user: "Как отсортировать колоду карт по мастям?" })],
    ["before_reference_era", () => one({ user: "How do I sort a list of cards?", time: T2025_EARLY })],
    ["excluded_model", () => one({ user: "How do I sort a list of cards?", answerMeta: { model_slug: "gpt-4o-mini" } })],
  ];
  for (const [rule, build] of dropCases) {
    test(`drops: ${rule}`, () => {
      const [turn] = build();
      expect(turn!.reasons).toContain(rule);
    });
  }

  test("prior context over 96k drops the later turn only", () => {
    const conv = makeConv({ id: "ember" }, [
      { user: "How do I sort a list of cards?", answer: "Start with the suit. ".repeat(5000) },
      { user: "And how do I handle jokers in that list?" },
    ]);
    const [first, second] = buildTurns(conv as never);
    expect(first!.reasons).not.toContain("prior_context_over_96k");
    expect(second!.reasons).toContain("prior_context_over_96k");
  });

  test("earlier context we lack taints the turns after it", () => {
    const conv = makeConv({ id: "indigo" }, [
      { user: "", userParts: [""], answer: "I could not read the attachment, please paste the text here." },
      { user: "Then how do I sort a list of cards by suit?" },
    ]);
    const [, second] = buildTurns(conv as never);
    expect(second!.reasons).toContain("earlier_context_missing");
  });

  test("earlier context we lack taints only the next three turns", () => {
    const plain = (i: number) => ({ user: `Question ${i} about sorting a list of cards by suit?` });
    const conv = makeConv({ id: "iris" }, [
      { user: "Look at this file", userMeta: { attachments: [{ id: "file-1", name: "cards.csv" }] } },
      plain(1), plain(2), plain(3), plain(4), plain(5),
    ]);
    const turns = buildTurns(conv as never);
    const flagged = turns.map((t) => t.reasons.includes("earlier_context_missing"));
    expect(flagged).toEqual([false, true, true, true, false, false]);
  });

  test("near misses stay", () => {
    const keeps: TurnRecord[] = [
      ...one({ user: "How do I sort a list of cards?" }, { template: null, memoryScope: "global_enabled" }),
      ...one({ user: "How do I sort a list of cards?", time: T2025_LATE }),
      ...one({ user: "How do I sort a list of cards?", answerMeta: { model_slug: "gpt-4o" } }),
      ...one({ user: "Quel café sert le meilleur résumé de la ville?" }),
    ];
    for (const t of keeps) expect(t.reasons).toEqual([]);
    expect(keeps).toHaveLength(4);
    // "hi" is only tiny as a first turn.
    const conv = makeConv({ id: "iris" }, [{ user: "How do I sort a list of cards?" }, { user: "hi" }]);
    expect(buildTurns(conv as never)[1]!.reasons).not.toContain("tiny_first_turn");
    // A user message with no answer at all is a short-answer drop, not a crash.
    const bare = makeConv({ id: "daisy" }, [{ user: "How do I sort a list of cards?" }]);
    (bare.mapping as Record<string, { message: { author: { role: string } } }>)["daisy-n1"]!.message.author.role = "tool";
    expect(buildTurns(bare as never)[0]!.reasons).toContain("no_answer_or_short");
  });
});

const prompts = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `${PERSONAS[i % PERSONAS.length]} wants a plan for item ${i} of the garden project`);

describe("dedupe", () => {
  test("keeps one of an exact duplicate prompt and flags the rest", () => {
    const convs = [
      makeConv({ id: "alfred" }, [{ user: "How do I sort a list of cards by suit?" }]),
      makeConv({ id: "astro" }, [{ user: "how do I sort   a list of cards by suit?" }]),
      makeConv({ id: "atlas" }, [{ user: "How do I sort a list of cards by suit?", answer: "No." }]),
    ];
    const { stats } = extract(() => [convs]);
    expect(stats.perRule.duplicate).toBe(2);
    expect(stats.kept).toBe(1);
  });

  test("prefers the copy that has no other drop reason", () => {
    const convs = [
      makeConv({ id: "alfred" }, [{ user: "How do I sort a list of cards by suit?", answer: "No." }]),
      makeConv({ id: "astro" }, [{ user: "How do I sort a list of cards by suit?" }]),
    ];
    const { stats, turns } = extract(() => [convs]);
    expect(stats.kept).toBe(1);
    expect(turns.map((t) => t.conversationId)).toEqual(["astro"]);
  });
});

describe("sample", () => {
  const build = (): unknown[][] => {
    const convs: unknown[] = [];
    prompts(70).forEach((p, i) => {
      const time = i % 2 === 0 ? T2026 : T2025_LATE;
      convs.push(makeConv({ id: `${PERSONAS[i % PERSONAS.length]}-${i}` }, [
        { user: `${p}`, time },
        { user: `${p}, and what comes after step ${i}?`, time },
        { user: `${p}, last follow up on step ${i + 100}?`, time },
      ]));
    });
    convs.push(makeConv({ id: "web-one" }, [{ user: "Which lamp should I buy for a desk?", tools: [{ name: "web.run" }], answerMeta: { content_references: [{ type: "grouped_webpages" }] } }]));
    convs.push(makeConv({ id: "vision-one" }, [{ user: "What is this plant in the picture?", userContentType: "multimodal_text", userParts: ["What is this plant in the picture?", { content_type: "image_asset_pointer" }] }]));
    return [convs.slice(0, 35), convs.slice(35)];
  };

  test("same seed gives the same sample, another seed gives another", () => {
    const a = extract(() => build(), { seed: 7 });
    const b = extract(() => build(), { seed: 7 });
    const c = extract(() => build(), { seed: 8 });
    expect(a.candidates).toEqual(b.candidates);
    expect(a.turns).toEqual(b.turns);
    expect(a.candidates.length).toBeGreaterThan(10);
    expect(c.candidates.map((x) => x.id)).not.toEqual(a.candidates.map((x) => x.id));
  });

  test("one prompt per conversation, side strata marked, turns match candidates", () => {
    const { candidates, turns, stats } = extract(() => build(), { seed: 11 });
    const convIds = candidates.map((c) => c.conversationId);
    expect(new Set(convIds).size).toBe(convIds.length);
    expect(candidates.find((c) => c.conversationId === "web-one")).toMatchObject({ stratum: "side_web", side: true });
    expect(candidates.find((c) => c.conversationId === "vision-one")).toMatchObject({ stratum: "side_vision", side: true });
    expect(candidates.filter((c) => !c.side).every((c) => !c.stratum.startsWith("side_"))).toBe(true);
    expect(turns.map((t) => t.id)).toEqual(candidates.map((c) => c.id));
    expect(turns.every((t) => t.target.length > 0)).toBe(true);
    expect(stats.sampled).toBe(candidates.length);
    expect(Object.values(stats.perStratum).reduce((n, s) => n + s.sampled, 0)).toBe(candidates.length);
  });

  test("the sample mixes first and later turn positions", () => {
    const { candidates } = extract(() => build(), { seed: 3 });
    const main = candidates.filter((c) => !c.side);
    expect(main.length).toBeGreaterThan(0);
    const positions = new Set(main.map((c) => (c.position === 0 ? "first" : c.position <= 2 ? "mid" : "late")));
    expect(positions.has("first")).toBe(true);
    expect(positions.has("mid")).toBe(true);
  });
});

describe("quotas", () => {
  test("a full stratum takes 60 percent from 2026 and a 50/30/20 position mix", () => {
    const convs: unknown[] = [];
    for (let i = 0; i < 120; i++) {
      const time = i % 2 === 0 ? T2026 : T2025_LATE;
      const name = PERSONAS[i % PERSONAS.length];
      convs.push(makeConv({ id: `${name}-${i}` }, [
        { user: `Moss number ${i} with ${name}?`, time },
        { user: `Fern number ${i} with ${name}?`, time },
        { user: `Reed number ${i} with ${name}?`, time },
        { user: `Sedge number ${i} with ${name}?`, time },
      ]));
    }
    const { candidates, turns, stats } = extract(() => [convs], { seed: 9 });
    const quick = turns.filter((t) => t.stratum === "quick_question");
    expect(stats.perStratum.quick_question!.sampled).toBe(10);
    expect(quick.filter((t) => t.year === 2026)).toHaveLength(6);
    const bucket = (p: number): string => (p === 0 ? "first" : p <= 2 ? "mid" : "late");
    const mix = (list: typeof quick, b: string): number => list.filter((t) => bucket(t.position) === b).length;
    expect([mix(quick, "first"), mix(quick, "mid"), mix(quick, "late")]).toEqual([5, 3, 2]);
    expect(candidates.filter((c) => c.stratum === "quick_question")).toHaveLength(10);
  });
});

describe("vision side stratum", () => {
  test("only pictures present on disk make the pool", () => {
    const parts = (id: string) => [{ content_type: "image_asset_pointer", asset_pointer: `file-service://${id}` }, "What breed is the dog in this picture?"];
    const convs = [
      makeConv({ id: "ember" }, [{ user: "What breed is the dog in this picture?", userParts: parts("file-HAVE") as never }]),
      makeConv({ id: "nova" }, [{ user: "What breed is the dog in this picture?", userParts: parts("file-MISSING") as never }]),
    ];
    const result = extract(() => [convs], { seed: 3, hasImageFile: (p) => p === "file-HAVE" });
    expect(result.stats.perStratum.side_vision!.pool).toBe(1);
  });
});

describe("outputs", () => {
  test("stats.json and the candidate list hold no message text; turns.jsonl does", () => {
    const dir = mkdtempSync(join(tmpdir(), "gap-extract-"));
    try {
      const exportDir = join(dir, "export");
      const outDir = join(dir, "out");
      mkdirSync(exportDir);
      const marker = "ZEBRAMARKER";
      const a = [
        makeConv({ id: "clover" }, [{ user: `How do I sort ${marker} cards by suit?`, answer: `Sort ${marker} cards by suit first, then by rank within each suit.` }]),
        makeConv({ id: "cosmo" }, [{ user: `Tell me the ${marker} hedge story`, time: T2025_EARLY }]),
      ];
      const b = [makeConv({ id: "daisy" }, [{ user: `Explain how ${marker} pruning works`, answer: `Pruning ${marker} branches early keeps the shape of the plant tidy.` }])];
      writeFileSync(join(exportDir, "conversations-001.json"), JSON.stringify(a));
      writeFileSync(join(exportDir, "conversations-000.json"), JSON.stringify(b));
      writeFileSync(join(exportDir, "notes.json"), "not an export file");

      const result = extract(() => readExportDir(exportDir), { seed: 5 });
      writeOutputs(result, outDir);
      const stats = readFileSync(join(outDir, "stats.json"), "utf8");
      const cands = readFileSync(join(outDir, "sample-candidates-v1.json"), "utf8");
      const turns = readFileSync(join(outDir, "corpus", "turns.jsonl"), "utf8");
      expect(stats).not.toContain(marker);
      expect(cands).not.toContain(marker);
      expect(formatStats(result.stats)).not.toContain(marker);
      expect(turns).toContain(marker);
      const parsed = JSON.parse(stats) as { perRule: Record<string, number> };
      expect(Object.keys(parsed.perRule)).toEqual([...RULES]);
      expect(parsed.perRule.before_reference_era).toBe(1);
      expect(turns.trim().split("\n")).toHaveLength(result.turns.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an export folder with no conversation files is a clear error", () => {
    const dir = mkdtempSync(join(tmpdir(), "gap-extract-"));
    try {
      expect(() => [...readExportDir(dir)]).toThrow(/--export/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
