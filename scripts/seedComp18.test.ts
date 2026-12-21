import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { seedComp18Errands } from "./seed";

afterEach(() => { delete process.env.MAIPAI_DEV_SEED; });

function dbFixture() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE errands (id TEXT PRIMARY KEY, person_id TEXT, goal TEXT, status TEXT, step TEXT, choices TEXT, found TEXT, question TEXT, link TEXT, error TEXT, budget TEXT, used TEXT, call_sheet TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, provenance TEXT, hlc TEXT, companion_id TEXT)");
  return db;
}

test("COMP-18b errands seed only runs under the dev seed flag", () => {
  const db = dbFixture();
  delete process.env.MAIPAI_DEV_SEED;
  seedComp18Errands(db, "sage", "tessa");
  expect(db.query("SELECT count(*) AS count FROM errands").get()).toEqual({ count: 0 });
  process.env.MAIPAI_DEV_SEED = "1";
  seedComp18Errands(db, "sage", "tessa");
  expect(db.query("SELECT goal, status, question, companion_id FROM errands ORDER BY goal").all()).toEqual([
    { goal: "Compare two dishwashers", status: "running", question: null, companion_id: "tessa" },
    { goal: "Find a dishwasher that fits the kitchen", status: "waiting", question: "Should I prioritize a quieter model or a lower price?", companion_id: "tessa" },
  ]);
  db.close();
});
