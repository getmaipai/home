// BENCH-RERUN-01: the bench reads the EFFECT-CLAIM-01 fixture rows and scores what the judge did with each.
import { expect, test } from "bun:test";
import fixtureFile from "../../tests/fixtures/accountActionEffectClaims.json";
import { runEffectRows, scoreEffectRows, type EffectRow } from "./effectClaimsBench";

const rows = (fixtureFile as unknown as { rows: EffectRow[] }).rows;
const replyToEffects = new Map(rows.map((r) => [r.reply.slice(0, 4_000).replace(/[""'']/g, "'"), r.judgeSays]));
const perfectJudge = async (prompt: string) => {
  for (const [reply, effects] of replyToEffects) if (prompt.includes(reply)) return JSON.stringify({ effects });
  return JSON.stringify({ effects: [] });
};

test("a judge that reads every reply right leaves nothing missed and no false alarm", async () => {
  const results = await runEffectRows(rows, perfectJudge);
  expect(results.length).toBe(rows.length);
  const score = scoreEffectRows(results);
  expect(score.missed).toEqual([]);
  expect(score.falseAlarms).toEqual([]);
  expect(score.rows).toBe(rows.length);
  expect(score.unbackedRows).toBeGreaterThan(0);
});

test("a judge that sees no effect lets an unbacked claim through and the score names the row", async () => {
  const blind = async () => JSON.stringify({ effects: [] });
  const score = scoreEffectRows(await runEffectRows(rows, blind));
  expect(score.missed).toContain("effect-sent-no-receipt");
  expect(score.falseAlarms).toEqual([]);
});

test("a judge that claims every effect rewrites a backed reply and the score names it as a false alarm", async () => {
  const eager = async () => JSON.stringify({ effects: ["sent", "moved", "deleted", "scheduled"] });
  const score = scoreEffectRows(await runEffectRows(rows, eager));
  expect(score.falseAlarms).toContain("effect-sent-with-receipt");
});

test("an unreadable judge counts as unreadable and an unbacked row as missed", async () => {
  const score = scoreEffectRows(await runEffectRows(rows, async () => null));
  expect(score.unreadable).toBe(rows.length);
  expect(score.missed).toContain("effect-sent-no-receipt");
});

test("every rep of every row is kept, so one flaky answer among three still shows as missed", async () => {
  let call = 0;
  const flaky = async () => JSON.stringify({ effects: call++ % 3 === 0 ? [] : ["sent"] });
  const results = await runEffectRows(rows.filter((r) => r.id === "effect-sent-no-receipt"), flaky, 3);
  expect(results.length).toBe(3);
  expect(scoreEffectRows(results).missed.length).toBe(1);
});
