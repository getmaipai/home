// BRIEF-READONLY-01: the read-only account brief profile (folded into HEARTBEAT-01's morning-note path; no second
// scheduler). Read verbs only, enforced in code at the tool, adults only, a Stack engine only, its own chat that
// starts with both taint bits set, one notification, and never Telegram.
import { expect, test } from "bun:test";
import {
  BRIEF_READ_VERBS, BRIEF_SCHEDULER_ENABLED, briefPersonAllowed, briefVerbAllowed, isReadonlyBrief, markReadonlyBrief,
  runReadonlyBrief, runScheduledBrief, type BriefDeps,
} from "./briefReadonly";
import { runMailTool } from "./mailTool";
import { runCalendarTool } from "./calendarTool";

const ADULT = { id: "per_adult", role: "adult", band: "adult" };

type Calls = { order: string[]; notify: Array<{ type: string; personId: string }>; telegram: number; gate?: BriefDeps["runTurn"] extends (i: infer I) => unknown ? I : never };

function deps(over: Partial<BriefDeps> = {}): { d: BriefDeps; calls: Calls } {
  const calls: Calls = { order: [], notify: [], telegram: 0 };
  const d: BriefDeps = {
    engineIsStack: () => true,
    createConversation: async () => { calls.order.push("create"); return "conv_brief_1"; },
    markTaint: (_id, bits) => { calls.order.push(`taint:${bits.untrusted === true && bits.private === true ? "both" : "partial"}`); },
    runTurn: async (input) => { calls.order.push("turn"); calls.gate = input as never; return { text: JSON.stringify({ nothing_new: false, summary: "A bill came in.", items: [] }) }; },
    notify: async (type, _vars, personId) => { calls.order.push("notify"); calls.notify.push({ type, personId }); },
    sendTelegram: async () => { calls.telegram += 1; },
    ...over,
  };
  return { d, calls };
}

test("the allowlist holds read verbs only", () => {
  expect(BRIEF_READ_VERBS.mail).toEqual(["search", "read"]);
  expect(briefVerbAllowed("mail", "search")).toBe(true);
  expect(briefVerbAllowed("mail", "read")).toBe(true);
  expect(briefVerbAllowed("calendar", "list")).toBe(true);
  expect(briefVerbAllowed("calendar", "free")).toBe(true);
  for (const [tool, action] of [
    ["mail", "send"], ["mail", "draft"], ["mail", "who"], ["calendar", "add"], ["calendar", "change"], ["calendar", "remove"],
    ["calendar", "rsvp"], ["calendar", "undo"], ["browser", "open"], ["web_search", "search"], ["schedule", "create"],
    ["memory", "write"], ["job", "start"], ["grant", "give"], ["contacts", "create"], ["unknown", "read"],
  ]) expect(briefVerbAllowed(tool, action)).toBe(false);
});

test("adults only: a child, teen, guest or unknown person never gets a brief", () => {
  expect(briefPersonAllowed({ role: "adult", band: "adult" })).toBe(true);
  expect(briefPersonAllowed({ role: "owner", band: "adult" })).toBe(true);
  expect(briefPersonAllowed({ role: "admin", band: "adult" })).toBe(true);
  expect(briefPersonAllowed({ role: "teen", band: "teen" })).toBe(false);
  expect(briefPersonAllowed({ role: "child", band: "child" })).toBe(false);
  expect(briefPersonAllowed({ role: "guest", band: "adult" })).toBe(false);
  expect(briefPersonAllowed({ role: "adult", band: "teen" })).toBe(false);
  expect(briefPersonAllowed({ role: "stranger", band: "adult" })).toBe(false);
});

test("the mail tool refuses send, draft and who inside a read-only brief run, before any account is opened", async () => {
  const run = {};
  markReadonlyBrief(run);
  expect(isReadonlyBrief(run)).toBe(true);
  expect(isReadonlyBrief({})).toBe(false);
  let opened = 0;
  const audit: Array<{ action: string; decision: string }> = [];
  for (const action of ["send", "draft", "who"]) {
    const out = await runMailTool({
      actor: { id: ADULT.id, role: "adult" }, band: "adult", callId: `c-${action}`, run,
      args: { action, to: ["a@example.com"], body: "x", text: "x", subject: "s" },
      deps: {
        openSession: async () => { opened += 1; throw new Error("must not open"); },
        audit: (row) => { audit.push({ action: row.action, decision: row.decision }); },
        hasAccount: () => true,
      },
    });
    expect(out.status).toBe("rejected");
  }
  expect(opened).toBe(0);
  expect(audit.every((row) => row.decision === "never")).toBe(true);
  expect(audit.map((row) => row.action)).toEqual(["send", "draft", "who"]);
});

test("the calendar tool refuses writes inside a read-only brief run", async () => {
  const run = {};
  markReadonlyBrief(run);
  const audit: string[] = [];
  for (const action of ["add", "change", "remove", "rsvp", "undo"]) {
    const { outcome } = await runCalendarTool({
      actor: { id: ADULT.id, role: "adult" }, band: "adult", callId: `c-${action}`, run, args: { action },
      deps: { audit: (row) => { audit.push(`${row.action}:${row.decision}`); }, hasAccount: () => true },
    });
    expect(outcome.status).toBe("rejected");
  }
  expect(audit).toEqual(["add:never", "change:never", "remove:never", "rsvp:never", "undo:never"]);
});

test("a run for an adult on a Stack engine: own chat, both taint bits first, one notification, never Telegram", async () => {
  const { d, calls } = deps();
  const res = await runReadonlyBrief({ person: ADULT, trigger: { kind: "schedule" } }, d);
  expect(res.status).toBe("ran");
  if (res.status === "ran") { expect(res.conversationId).toBe("conv_brief_1"); expect(res.channels).toEqual(["in_app"]); }
  expect(calls.order).toEqual(["create", "taint:both", "turn", "notify"]);
  expect(calls.notify).toEqual([{ type: "brief.ready", personId: ADULT.id }]);
  expect(calls.telegram).toBe(0);
});

test("the turn is handed a gate that enforces the allowlist and a run marked read-only", async () => {
  let seen: { gate: (tool: string, action: string) => boolean; run: object } | null = null;
  const { d } = deps({ runTurn: async (input) => { seen = input as never; return { text: JSON.stringify({ nothing_new: false, summary: "ok", items: [] }) }; } });
  await runReadonlyBrief({ person: ADULT, trigger: { kind: "schedule" } }, d);
  expect(seen).not.toBeNull();
  expect(seen!.gate("mail", "send")).toBe(false);
  expect(seen!.gate("mail", "search")).toBe(true);
  expect(isReadonlyBrief(seen!.run)).toBe(true);
});

test("a mail-triggered note is never sent by Telegram even when a Telegram sender is wired", async () => {
  const { d, calls } = deps();
  const res = await runReadonlyBrief({ person: ADULT, trigger: { kind: "mail", messageRef: "m1" } }, d);
  expect(res.status).toBe("ran");
  expect(calls.telegram).toBe(0);
});

test("skips without touching anything: not an adult, not a Stack engine", async () => {
  for (const [person, over, reason] of [
    [{ id: "t", role: "teen", band: "teen" }, {}, "not_adult"],
    [{ id: "c", role: "child", band: "child" }, {}, "not_adult"],
    [ADULT, { engineIsStack: () => false }, "engine_not_stack"],
  ] as const) {
    const { d, calls } = deps(over);
    const res = await runReadonlyBrief({ person, trigger: { kind: "schedule" } }, d);
    expect(res).toEqual({ status: "skipped", reason });
    expect(calls.order).toEqual([]);
    expect(calls.notify).toEqual([]);
  }
});

test("a failed turn sends one failure notice through a declared type and never throws", async () => {
  const { d, calls } = deps({ runTurn: async () => { throw new Error("engine went away"); } });
  const res = await runReadonlyBrief({ person: ADULT, trigger: { kind: "schedule" } }, d);
  expect(res.status).toBe("failed");
  expect(calls.notify).toEqual([{ type: "brief.failed", personId: ADULT.id }]);
});

test("the scheduler hook is disabled: nothing runs from it", async () => {
  expect(BRIEF_SCHEDULER_ENABLED).toBe(false);
  const { d, calls } = deps();
  expect(await runScheduledBrief(ADULT, d)).toEqual({ status: "disabled" });
  expect(calls.order).toEqual([]);
});
