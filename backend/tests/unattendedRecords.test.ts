// MODEL-BG-SPEC-01 bench lane: every shipped chat model carries a measured unattended-turn result, a pass in
// MEASURED_UNATTENDED or a miss in MEASURED_UNATTENDED_FAIL (a miss is recorded, never hidden). Real bench runs fill
// the two tables (backend/scripts/bench/account-actions-studio.sh, bar in accountActionsScore.ts), so this runs only
// in the bench lane: MAIPAI_BENCH=1 bun test ./tests/unattendedRecords.test.ts
import { expect, test } from "bun:test";
import * as catalog from "@/lib/modelCatalog";

const lane = test.skipIf(!process.env.MAIPAI_BENCH);

lane("every shipped chat model has a measured unattended result, pass or fail, with a dated source line", () => {
  const passes = catalog.MEASURED_UNATTENDED as Record<string, string>;
  const misses = ((catalog as unknown as Record<string, unknown>).MEASURED_UNATTENDED_FAIL ?? {}) as Record<string, string>;
  const chat = catalog.CATALOG.filter((record) => record.role === "chat").map((record) => record.id);
  expect(chat.length).toBeGreaterThan(0);
  const missing = chat.filter((id) => !(id in passes) && !(id in misses));
  expect(missing).toEqual([]);
  for (const id of chat) {
    const line = passes[id] ?? misses[id];
    expect(line).toMatch(/AGENT-ACTION-BENCH-01/);
    expect(line).toMatch(/20\d\d-\d\d-\d\d/);
  }
  // A model is in one table, never both.
  expect(chat.filter((id) => id in passes && id in misses)).toEqual([]);
});
