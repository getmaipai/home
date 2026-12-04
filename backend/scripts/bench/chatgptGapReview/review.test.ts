import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// votes.js is a plain script shared with index.html, so it is loaded untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const V = require("./votes.js") as any;

type Pair = { id: string; question: string; a: string; b: string; truth: "A" | "B"; planted?: boolean };
const pairs = JSON.parse(readFileSync(new URL("./dummy-pairs.json", import.meta.url), "utf8")) as Pair[];
const PERSONAS = ["alfred", "astro", "atlas", "bramble", "bruno", "clover", "cosmo", "daisy", "ember", "indigo", "iris"];

describe("dummy data", () => {
  test("8 pairs, 2 planted, unique ids, truth is A or B", () => {
    expect(pairs.length).toBe(8);
    expect(pairs.filter((p) => p.planted).length).toBe(2);
    expect(new Set(pairs.map((p) => p.id)).size).toBe(8);
    for (const p of pairs) expect(["A", "B"]).toContain(p.truth);
  });
  test("persona names in questions come from the allowed list", () => {
    for (const p of pairs) {
      const name = /^Ask (\w+):/.exec(p.question)?.[1];
      expect(name && PERSONAS.includes(name)).toBe(true);
    }
  });
});

describe("side randomization", () => {
  test("a stored order is kept, whatever the generator says now", () => {
    const s = V.emptyState();
    expect(V.leftFor(s, "d1", () => 0.1)).toBe("A");
    expect(V.leftFor(s, "d1", () => 0.9)).toBe("A");
  });
  test("a reload (serialize then restore) keeps every order", () => {
    const s = V.emptyState();
    const orders = pairs.map((p, i) => V.leftFor(s, p.id, () => (i % 2 ? 0.9 : 0.1)));
    const again = V.restore(V.serialize(s));
    expect(pairs.map((p) => V.leftFor(again, p.id, () => 0.5))).toEqual(orders);
  });
  test("both orders occur with real randomness", () => {
    const s = V.emptyState();
    const seen = new Set(Array.from({ length: 200 }, (_, i) => V.leftFor(s, "x" + i)));
    expect(seen.size).toBe(2);
  });
});

describe("choice mapping", () => {
  test("left and right map back to the original labels", () => {
    expect(V.choiceFor("A", "left")).toBe("A");
    expect(V.choiceFor("A", "right")).toBe("B");
    expect(V.choiceFor("B", "left")).toBe("B");
    expect(V.choiceFor("B", "right")).toBe("A");
    expect(V.choiceFor("B", "tie")).toBe("tie");
  });
  test("an unknown side throws", () => {
    expect(() => V.choiceFor("A", "up")).toThrow();
  });
  test("castVote stores the original label, not the screen side", () => {
    const s = V.emptyState();
    s.order.d1 = "B";
    expect(V.castVote(s, "d1", "left", 1200, 1000)).toEqual({ id: "d1", choice: "B", left: "B", tags: [], other: [], ms: 1200, ts: 1000 });
    s.order.d2 = "B";
    expect(V.castVote(s, "d2", "right", 10, 2000).choice).toBe("A");
  });
});

describe("tags", () => {
  test("toggle on, off, sorted in chip order, and an unknown tag throws", () => {
    const s = V.emptyState();
    expect(V.toggleTag(s, "d1", "safer")).toEqual(["safer"]);
    expect(V.toggleTag(s, "d1", "clearer")).toEqual(["clearer", "safer"]);
    expect(V.toggleTag(s, "d1", "safer")).toEqual(["clearer"]);
    expect(() => V.toggleTag(s, "d1", "nope")).toThrow();
  });
  test("keys 4 to 9 and 0 reach all 7 tags", () => {
    const names = Object.keys(V.TAG_KEYS).map((k) => V.TAGS[V.TAG_KEYS[k]]);
    expect(new Set(names).size).toBe(7);
    expect(V.TAGS[V.TAG_KEYS["4"]]).toBe("clearer");
    expect(V.TAGS[V.TAG_KEYS["9"]]).toBe("funnier");
  });
  test("tags set before the vote land in the vote, later toggles update it", () => {
    const s = V.emptyState();
    V.toggleTag(s, "d1", "shorter");
    expect(V.castVote(s, "d1", "tie", 5, 1, () => 0.1).tags).toEqual(["shorter"]);
    V.toggleTag(s, "d1", "funnier");
    expect(s.votes.d1.tags).toEqual(["shorter", "funnier"]);
  });
});

describe("undo", () => {
  test("removes the last vote and returns its id", () => {
    const s = V.emptyState();
    V.castVote(s, "d1", "left", 1, 1, () => 0.1);
    V.castVote(s, "d2", "right", 1, 2, () => 0.1);
    expect(V.undo(s)).toBe("d2");
    expect(Object.keys(s.votes)).toEqual(["d1"]);
    expect(V.undo(s)).toBe("d1");
    expect(V.undo(s)).toBeNull();
    expect(V.progress(pairs, s).done).toBe(0);
  });
  test("undoing a changed vote restores the earlier one", () => {
    const s = V.emptyState();
    V.castVote(s, "d1", "left", 1, 1, () => 0.1);
    V.castVote(s, "d1", "tie", 2, 2);
    expect(s.votes.d1.choice).toBe("tie");
    V.undo(s);
    expect(s.votes.d1.choice).toBe("A");
  });
});

describe("jsonl export", () => {
  test("one object per line, fixed fields, ordered by ts, ends with a newline", () => {
    const s = V.emptyState();
    V.castVote(s, "d2", "right", 300, 2000, () => 0.9);
    V.toggleTag(s, "d1", "safer");
    V.castVote(s, "d1", "left", 100, 1000, () => 0.1);
    const text = V.toJsonl(s) as string;
    expect(text.endsWith("\n")).toBe(true);
    const lines = text.trimEnd().split("\n");
    expect(lines.length).toBe(2);
    const rows = lines.map((l) => JSON.parse(l));
    expect(rows[0]).toEqual({ id: "d1", choice: "A", left: "A", tags: ["safer"], other: [], ms: 100, ts: 1000 });
    expect(rows[1]).toEqual({ id: "d2", choice: "A", left: "B", tags: [], other: [], ms: 300, ts: 2000 });
    expect(Object.keys(rows[0])).toEqual(["id", "choice", "left", "tags", "other", "ms", "ts"]);
  });
  test("no votes gives an empty string", () => {
    expect(V.toJsonl(V.emptyState())).toBe("");
  });
});

describe("planted accuracy", () => {
  test("counts planted pairs voted for the truth; a tie and a skip are not correct", () => {
    const planted = pairs.filter((p) => p.planted);
    const p1 = planted[0]!;
    const p2 = planted[1]!;
    const s = V.emptyState();
    expect(V.plantedAccuracy(pairs, s)).toEqual({ planted: 2, answered: 0, correct: 0 });
    s.order[p1.id] = p1.truth; // truth on the left, vote left: correct
    V.castVote(s, p1.id, "left", 1, 1);
    expect(V.plantedAccuracy(pairs, s)).toEqual({ planted: 2, answered: 1, correct: 1 });
    s.order[p2.id] = V.other(p2.truth); // truth on the right, vote left: wrong
    V.castVote(s, p2.id, "left", 1, 2);
    expect(V.plantedAccuracy(pairs, s)).toEqual({ planted: 2, answered: 2, correct: 1 });
    V.castVote(s, p2.id, "right", 1, 3); // now right, the truth: correct
    expect(V.plantedAccuracy(pairs, s)).toEqual({ planted: 2, answered: 2, correct: 2 });
    V.castVote(s, p2.id, "tie", 1, 4);
    expect(V.plantedAccuracy(pairs, s)).toEqual({ planted: 2, answered: 2, correct: 1 });
    V.castVote(s, pairs.find((p) => !p.planted)!.id, "left", 1, 5);
    expect(V.plantedAccuracy(pairs, s).answered).toBe(2);
  });
});

describe("persistence and progress", () => {
  test("restore survives bad input", () => {
    expect(V.restore("{not json").votes).toEqual({});
    expect(V.restore(null).history).toEqual([]);
  });
  test("votes survive serialize and restore", () => {
    const s = V.emptyState();
    V.castVote(s, "d1", "left", 1, 1, () => 0.1);
    expect(V.restore(V.serialize(s)).votes.d1.choice).toBe("A");
    expect(V.progress(pairs, s)).toEqual({ done: 1, total: 8 });
  });
});

describe("page safety", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  test("answers go through the escaping markdown renderer, never raw into innerHTML", () => {
    const uses = html.match(/innerHTML\s*=\s*[^;]*/g) ?? [];
    expect(uses.length).toBe(2);
    for (const u of uses) expect(u).toMatch(/GapMarkdown\.render\(texts\[[01]\]\)/);
    const md = readFileSync(new URL("./md.js", import.meta.url), "utf8");
    expect(md).toMatch(/replace\(\/&\/g, "&amp;"\)\.replace\(\/<\/g, "&lt;"\)/);
  });
  test("no absolute URLs or libraries", () => {
    expect(html).not.toMatch(/https?:\/\//);
  });
});

describe("other-side tags", () => {
  test("toggleOther records what the unpicked answer did better, in the vote", () => {
    const s = V.emptyState();
    V.toggleOther(s, "d1", "shorter");
    expect(V.castVote(s, "d1", "left", 5, 1).other).toEqual(["shorter"]);
    V.toggleOther(s, "d1", "shorter");
    expect(s.votes.d1.other).toEqual([]);
  });
});
