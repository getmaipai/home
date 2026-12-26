import { expect, test } from "bun:test";
import { buildWorkerUsage, limitState, workerUsage, type LiveUsage } from "@/shell/composer/workerUsage";
import { buildPickerGroups } from "@/shell/composer/composerPickerGroups";
import { codeAgentFixtures, mergeLiveAgents } from "@/shell/composer/composerPick";

/** What the hub's options routes report (the only source of a meter). */
const LIVE: LiveUsage = {
  "claude-code": { state: "ready", limits: { windows: [{ window: "weekly", label: "Weekly limit", used_percent: 23 }], exhausted: false } },
  codex: { state: "ready", limits: { windows: [{ window: "5 hour", label: "5-hour window", used_percent: 41 }, { window: "weekly", label: "Weekly limit", used_percent: 18 }], exhausted: false } },
};
const HANDLERS = { permission: "ask" as const, onPermission() {}, onModel() {}, onEffort() {} };
const items = (groups: ReturnType<typeof buildPickerGroups>) => groups.flatMap((g) => g.items);

test("a limit is ok, near at 80%, capped at 100%", () => {
  expect(limitState(41)).toBe("ok");
  expect(limitState(80)).toBe("near");
  expect(limitState(99)).toBe("near");
  expect(limitState(100)).toBe("capped");
});

test("coding off gives no meters at all", () => {
  expect(workerUsage(false)).toEqual([]);
});

test("the hub reports nothing: no worker has a meter, no figure, no dollar string", () => {
  for (const live of [undefined, {}, { codex: undefined, "claude-code": undefined }, { codex: { state: "ready" as const, limits: null } }]) {
    for (const worker of workerUsage(true, live)) {
      expect(worker.windows).toBeNull();
      expect(worker.state).toBe("unavailable");
    }
  }
});

test("the local coder never has a meter, even if a limits answer names it", () => {
  const live = { ...LIVE, local: { state: "ready", limits: { windows: [{ window: "weekly", label: "Weekly", used_percent: 9 }], exhausted: false } } } as LiveUsage;
  expect(workerUsage(true, live).find((w) => w.id === "local")).toBeUndefined();
});

test("a worker that is not ready shows no meter even with windows", () => {
  const worker = workerUsage(true, { codex: { state: "not_signed_in", limits: LIVE.codex!.limits } }).find((w) => w.id === "codex")!;
  expect(worker.windows).toBeNull();
});

test("with no usage data the picker has no meter, no percent and no dollar string for any worker", () => {
  const groups = buildPickerGroups({ codingOn: true, choice: { kind: "auto" }, chat: [], handlers: HANDLERS, agents: codeAgentFixtures(), usage: workerUsage(true) });
  for (const item of items(groups)) {
    expect(item.meta).toBeUndefined();
    expect(item.metaHint).toBeUndefined();
    expect(item.detail?.meters ?? []).toEqual([]);
    expect(`${item.description ?? ""} ${item.detail?.note ?? ""}`).not.toMatch(/%|\$/);
  }
  const live = mergeLiveAgents(codeAgentFixtures(), {});
  expect(JSON.stringify(live.map((a) => [a.usage, a.meters]))).not.toMatch(/%|\$/);
});

test("Claude Code reports a weekly window only, never a 5 hour one", () => {
  const claude = workerUsage(true, LIVE).find((w) => w.id === "claude-code")!;
  expect(claude.windows!.map((w) => w.window)).toEqual(["weekly"]);
  expect(claude.windows![0]!.words).toBe("23% of the weekly limit used");
  expect(claude.windows![0]!.resets).toBe("");
  expect(claude.state).toBe("ok");
});

test("Codex reports both a 5 hour and a weekly window", () => {
  const codex = workerUsage(true, LIVE).find((w) => w.id === "codex")!;
  expect(codex.windows!.map((w) => w.window)).toEqual(["5 hour", "weekly"]);
  expect(codex.windows![0]!.words).toBe("41% of the 5 hour limit used");
  expect(codex.windows![0]!.resets).toBe("");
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
  const usage = workerUsage(true, LIVE);
  const claude = usage.find((w) => w.id === "claude-code")!;
  const groups = buildPickerGroups({ codingOn: true, choice: { kind: "auto" }, chat: [], handlers: HANDLERS, usage });
  const item = items(groups).find((i) => i.id === "code:claude-code")!;
  expect(item.meta).toBe(`${claude.windows![0]!.usedPct}% used`);
  expect(item.metaHint).toBe(claude.windows![0]!.words);
  expect(item.detail!.meters!.map((m) => m.percent)).toEqual(claude.windows!.map((w) => w.usedPct));
  expect(item.detail!.meters!.map((m) => m.label)).toEqual(["Weekly limit"]);
  const codexItem = items(groups).find((i) => i.id === "code:codex")!;
  expect(codexItem.detail!.meters!.map((m) => m.label)).toEqual(["5 hour limit", "Weekly limit"]);
  expect(items(groups).find((i) => i.id === "code:local")!.meta).toBeUndefined();
});
