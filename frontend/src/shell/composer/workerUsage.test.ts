import { expect, test } from "bun:test";
import { buildWorkerUsage, limitState, workerUsage } from "@/shell/composer/workerUsage";
import { buildPickerGroups } from "@/shell/composer/composerPickerGroups";
import { codeAgentFixtures } from "@/shell/composer/composerPick";

test("a limit is ok, near at 80%, capped at 100%", () => {
  expect(limitState(41)).toBe("ok");
  expect(limitState(80)).toBe("near");
  expect(limitState(99)).toBe("near");
  expect(limitState(100)).toBe("capped");
});

test("coding off gives no meters at all", () => {
  expect(workerUsage(false)).toEqual([]);
});

test("a worker with no limits (local coder) or no ready account has windows null and state unavailable", () => {
  const all = workerUsage(true);
  for (const id of ["local", "claude-api"]) {
    const worker = all.find((w) => w.id === id)!;
    expect(worker.windows).toBeNull();
    expect(worker.state).toBe("unavailable");
  }
});

test("Claude Code reports a weekly window only, never a 5 hour one", () => {
  const claude = workerUsage(true).find((w) => w.id === "claude-code")!;
  expect(claude.windows!.map((w) => w.window)).toEqual(["weekly"]);
  expect(claude.windows![0]!.words).toBe("23% of the weekly limit used");
  expect(claude.windows![0]!.resets).toBe("Resets on Monday");
  expect(claude.state).toBe("ok");
});

test("Codex reports both a 5 hour and a weekly window", () => {
  const codex = workerUsage(true).find((w) => w.id === "codex")!;
  expect(codex.windows!.map((w) => w.window)).toEqual(["5 hour", "weekly"]);
  expect(codex.windows![0]!.words).toBe("41% of the 5 hour limit used");
  expect(codex.windows![0]!.resets).toBe("Resets in 2 h 10 min");
});

test("a label that names no known window is dropped, never invented as weekly", () => {
  const rows = buildWorkerUsage([{ id: "codex", name: "Codex", ready: true, limits: [{ label: "Mystery", percent: 5, resets: "soon" }] }]);
  expect(rows[0]!.windows).toBeNull();
  expect(rows[0]!.state).toBe("unavailable");
});

test("the worst window sets the worker's state; a missing window is not drawn", () => {
  const rows = buildWorkerUsage([
    { id: "claude-code", name: "Claude Code", ready: true, limits: [{ label: "5-hour window", percent: 85, resets: "in 1 h" }, { label: "7-day window", percent: 100, resets: "on Monday" }] },
    { id: "codex", name: "Codex", ready: true, limits: [] },
  ]);
  expect(rows[0]!.state).toBe("capped");
  expect(rows[1]!.windows).toBeNull();
  expect(rows[1]!.state).toBe("unavailable");
});

test("the picker row and its detail meters render from the same definition", () => {
  const claude = workerUsage(true).find((w) => w.id === "claude-code")!;
  const groups = buildPickerGroups({ codingOn: true, choice: { kind: "auto" }, chat: [], handlers: { permission: "ask", onPermission() {}, onModel() {}, onEffort() {} } });
  const item = groups.flatMap((g) => g.items).find((i) => i.id === "code:claude-code")!;
  expect(item.meta).toBe(`${claude.windows![0]!.usedPct}% used`);
  expect(item.metaHint).toBe(`${claude.windows![0]!.words}. ${claude.windows![0]!.resets}`);
  expect(item.detail!.meters!.map((m) => m.percent)).toEqual(claude.windows!.map((w) => w.usedPct));
  expect(item.detail!.meters!.map((m) => m.label)).toEqual(["Weekly limit"]);
  const codexItem = groups.flatMap((g) => g.items).find((i) => i.id === "code:codex")!;
  expect(codexItem.detail!.meters!.map((m) => m.label)).toEqual(["5 hour limit", "Weekly limit"]);
  expect(codeAgentFixtures().length).toBeGreaterThan(0);
});
