import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listIssues } from "@/lib/issues";
import { syncHomeKeeperIssues } from "@/lib/homeKeeper";
import { resetDb } from "../../tests/reset-db";

const dir = mkdtempSync(join(tmpdir(), "home-keeper-"));
const file = join(dir, "status.json");
const now = 1_800_000_000;
const write = (state: string, extra: Record<string, unknown> = {}) => writeFileSync(file, JSON.stringify({
  heartbeat: now, state, since: now - 60, downSince: now - 300, step: "restart", result: "ok", tag: "v0.1.5", schema: 187,
  databaseSchema: 187, timings: { cleanup: 0, restart: 12, reinstall: 0 }, ...extra,
}));
const open = () => listIssues().filter((issue) => issue.source === "keeper").map((issue) => [issue.key, issue.severity]);

beforeEach(() => { resetDb(); process.env.MAIPAI_KEEPER_STATUS = file; });
afterEach(() => { delete process.env.MAIPAI_KEEPER_STATUS; rmSync(file, { force: true }); resetDb(); });

test("no status file means no keeper here and nothing to say", async () => {
  await syncHomeKeeperIssues(now);
  expect(open()).toEqual([]);
});

test("a repair is reported once and clears when the keeper is back to ok", async () => {
  write("repaired");
  await syncHomeKeeperIssues(now);
  await syncHomeKeeperIssues(now + 30);
  expect(open()).toEqual([["keeper.repaired", "error"]]);
  write("ok", { heartbeat: now + 60, downSince: null });
  await syncHomeKeeperIssues(now + 60);
  expect(open()).toEqual([]);
});

test("needs you says in plain words why, and that nothing was deleted", async () => {
  write("needs_you", { result: "no_matching_tag" });
  await syncHomeKeeperIssues(now);
  const [issue] = listIssues().filter((item) => item.source === "keeper");
  expect(issue!.key).toBe("keeper.needs-you");
  expect(issue!.detail).toContain("cannot read your data");
  expect(issue!.detail).toContain("Nothing was deleted");
});

test("a heartbeat older than two minutes raises that the keeper is not running", async () => {
  write("ok", { downSince: null });
  await syncHomeKeeperIssues(now + 121);
  expect(open()).toEqual([["keeper.silent", "warning"]]);
});

test("a half written or foreign file is ignored", async () => {
  writeFileSync(file, '{"state":');
  await syncHomeKeeperIssues(now);
  expect(open()).toEqual([]);
});
