// The prompt-quality bench's fake mode, end to end: a stub chat engine on localhost answers the tool-call round and the song writer.
// Bench lane only (scripts/gate/flakes.json): it binds a local port, so it is not a gate test.
import { describe, expect, test } from "bun:test";
import { ROWS, runFake } from "../scripts/bench/prompt-quality-bench";
import { summarize } from "../scripts/bench/promptQualityScore";

describe("prompt-quality bench --fake", () => {
  test("has 20 rows per mode", () => {
    for (const mode of ["song", "sound", "speech"]) expect(ROWS.filter((row) => row.mode === mode)).toHaveLength(20);
  });

  test("a good model's tool calls come out of the real pipeline intact", async () => {
    const results = await runFake();
    expect(results).toHaveLength(60);
    const failing = results.filter((r) => r.checks.some((c) => !c.pass)).map((r) => `${r.id}: ${r.checks.filter((c) => !c.pass).map((c) => c.name).join(", ")}`);
    expect(failing).toEqual([]);
    expect(summarize(results).song.byCheck["instrumental correct"]).toBe(1);
  }, 60_000);
});
