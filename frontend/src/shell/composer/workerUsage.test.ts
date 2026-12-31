import { expect, test } from "bun:test";
import { buildWorkerUsage, limitState, workerUsage, type LiveUsage } from "@/shell/composer/workerUsage";
import { buildPickerPanel } from "@/shell/composer/composerPickerGroups";
import { codeAgentFixtures, mergeLiveAgents } from "@/shell/composer/composerPick";

/** What the hub's options routes report (the only source of a meter). */
const LIVE: LiveUsage = {
  "claude-code": { state: "ready", limits: { windows: [{ window: "weekly", label: "Weekly limit", used_percent: 23 }], exhausted: false } },
  codex: { state: "ready", limits: { windows: [{ window: "5 hour", label: "5-hour window", used_percent: 41 }, { window: "weekly", label: "Weekly limit", used_percent: 18 }], exhausted: false } },
};
const HANDLERS = { permission: "ask" as const, onPermission() {}, onModel() {}, onEffort() {} };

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

test("with no usage data the picker has no bar, no percent and no dollar string for any worker", () => {
  const panel = buildPickerPanel({ choice: { kind: "auto" }, handlers: HANDLERS, agents: codeAgentFixtures(), usage: workerUsage(true) });
  for (const provider of panel.providers) {
    expect(provider.meters).toBeUndefined();
    expect(`${provider.line} ${provider.notice?.text ?? ""}`).not.toMatch(/%|\$/);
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

const panelMeters = (usage: ReturnType<typeof workerUsage>, id: string) =>
  buildPickerPanel({ choice: { kind: "auto" }, handlers: HANDLERS, agents: codeAgentFixtures().map((agent) => ({ ...agent, confirmed: true })), usage }).providers.find((provider) => provider.id === id)!.meters;

test("the picker's meters come from the same definition, and the local coder has none", () => {
  const usage = workerUsage(true, LIVE);
  expect(panelMeters(usage, "codex")!.map((m) => [m.label, m.percent])).toEqual([["5 hour limit", 41], ["Weekly limit", 18]]);
  expect(panelMeters(usage, "local")).toBeUndefined();
});

// PREP-49: a worker with any full window is out; the lines name every window, and a window the program did not report says so.
const HOUR = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const codexWith = (windows: { window: string; label: string; used_percent: number; resets_at?: string | null }[], exhausted = false) =>
  workerUsage(true, { codex: { state: "ready", limits: { windows, exhausted } } }).find((w) => w.id === "codex")!;

test("any full window puts the worker out until the last full window resets", () => {
  const five = at(HOUR), week = at(48 * HOUR);
  expect(codexWith([{ window: "five_hour", label: "5h", used_percent: 100, resets_at: five }, { window: "seven_day", label: "w", used_percent: 40, resets_at: week }]).out).toEqual({ until: five });
  expect(codexWith([{ window: "five_hour", label: "5h", used_percent: 100, resets_at: five }, { window: "seven_day", label: "w", used_percent: 100, resets_at: week }]).out).toEqual({ until: week });
});

test("out is never guessed: room left or a passed reset is not out, and a missing reset time is said to be unknown", () => {
  expect(codexWith([{ window: "five_hour", label: "5h", used_percent: 99.6, resets_at: at(HOUR) }]).out).toBeUndefined();
  expect(codexWith([{ window: "five_hour", label: "5h", used_percent: 100, resets_at: at(-HOUR) }]).out).toBeUndefined();
  expect(codexWith([{ window: "five_hour", label: "5h", used_percent: 100, resets_at: null }]).out).toEqual({ until: null });
  expect(codexWith([], true).out).toEqual({ until: null });
});

test("every window has a meter: percent, bar and reset, or that it was not reported", () => {
  const usage = (windows: Parameters<typeof codexWith>[0]) => workerUsage(true, { codex: { state: "ready", limits: { windows, exhausted: false } } });
  const full = panelMeters(usage([{ window: "five_hour", label: "5h", used_percent: 100, resets_at: at(HOUR) }]), "codex")!;
  expect(full.map((m) => m.label)).toEqual(["5 hour limit", "Weekly limit"]);
  expect(full[0]).toMatchObject({ percent: 100, tone: "destructive" });
  expect(full[0]!.value).toMatch(/^100% used\. Resets .+\d/);
  expect(full[1]).toMatchObject({ value: "Not reported" });
  expect(full[1]!.percent).toBeUndefined();
  expect(panelMeters(usage([{ window: "weekly", label: "w", used_percent: 85 }]), "codex")![1]).toMatchObject({ value: "85% used. Reset time not reported", tone: "warning" });
  expect(panelMeters(usage([{ window: "gpt-pool", label: "Spark pool", used_percent: 100, resets_at: at(HOUR) }]), "codex")!.map((m) => m.label)).toEqual(["5 hour limit", "Weekly limit", "Spark pool"]);
});
