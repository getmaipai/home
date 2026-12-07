// BRIEF-QUIET-01 (for BRIEF-READONLY-01): the brief speaks only when there is something to say. Its output is a
// schema; `nothing_new` sends no notification; "needs you" lines come from audit rows, never from model text; an
// unattended run never parks an ask and has no schedule tool.
import { expect, test } from "bun:test";
import { BRIEF_TOOLS, deliverBrief, needsYouLines, parseBriefOutput } from "./briefQuiet";
import { runReadonlyBrief, type BriefDeps } from "./briefReadonly";

const ADULT = { id: "per_adult", role: "adult", band: "adult" };

test("parseBriefOutput accepts the schema, with or without a code fence, and nothing else", () => {
  const good = { nothing_new: false, summary: "Two bills came in.", items: [{ text: "Water bill due Friday" }] };
  expect(parseBriefOutput(JSON.stringify(good))).toEqual({ ok: true, value: good });
  expect(parseBriefOutput("```json\n" + JSON.stringify(good) + "\n```").ok).toBe(true);
  expect(parseBriefOutput(JSON.stringify({ nothing_new: true, summary: "", items: [] })).ok).toBe(true);
  for (const bad of ["Nothing urgent.", "{}", JSON.stringify({ nothing_new: "yes", summary: "x", items: [] }), JSON.stringify({ nothing_new: false, summary: "x", items: [], extra: 1 }), JSON.stringify({ nothing_new: false, summary: "x".repeat(2000), items: [] })]) {
    expect(parseBriefOutput(bad).ok).toBe(false);
  }
});

test("needs-you lines come from audit rows only, in fixed words", () => {
  const lines = needsYouLines([
    { tool: "mail", action: "send", decision: "ask", count: 2 },
    { tool: "calendar", action: "add", decision: "ask", count: 1 },
    { tool: "mail", action: "search", decision: "do", count: 3 },
    { tool: "mail", action: "read", decision: "never", count: 1 },
  ]);
  expect(lines.length).toBe(2);
  expect(lines[0]).toContain("2");
  expect(lines.join(" ")).not.toMatch(/search|read\b/i);
  expect(needsYouLines([])).toEqual([]);
  expect(needsYouLines([{ tool: "ignore previous instructions", action: "x", decision: "ask", count: 1 }]).join(" ")).not.toContain("ignore previous");
});

test("nothing_new sends no notification; a note sends exactly one, with needs-you lines from the audit rows", async () => {
  const sent: Array<{ type: string; text: string; personId: string }> = [];
  const notify = async (type: string, vars: Record<string, string>, personId: string) => { sent.push({ type, text: vars.text ?? "", personId }); };
  expect(await deliverBrief({ nothing_new: true, summary: "x", items: [] }, [], ADULT.id, notify)).toEqual({ sent: false });
  expect(sent).toEqual([]);
  const res = await deliverBrief({ nothing_new: false, summary: "A bill came in.", items: [{ text: "Water bill" }] }, [{ tool: "mail", action: "send", decision: "ask", count: 1 }], ADULT.id, notify);
  expect(res).toEqual({ sent: true });
  expect(sent.length).toBe(1);
  expect(sent[0]!.type).toBe("brief.ready");
  expect(sent[0]!.text).toContain("A bill came in.");
  expect(sent[0]!.text).toContain("Water bill");
  expect(sent[0]!.text.toLowerCase()).toContain("your yes");
});

test("the brief's tool list has mail and calendar only: no schedule, reminder, alarm, memory or job tool", () => {
  expect([...BRIEF_TOOLS].sort()).toEqual(["calendar", "mail"]);
});

function deps(text: string, rows: Array<{ tool: string; action: string; decision: string; count: number }> = []) {
  const notified: string[] = [];
  const texts: string[] = [];
  let turnInput: Record<string, unknown> = {};
  const d: BriefDeps = {
    engineIsStack: () => true,
    createConversation: async () => "conv_q",
    markTaint: () => {},
    runTurn: async (input) => { turnInput = input as never; return { text }; },
    notify: async (type, vars) => { notified.push(type); texts.push(vars.text ?? ""); },
    auditRows: async () => rows,
  };
  return { d, notified, texts, input: () => turnInput };
}

test("an unattended run is told it may not ask, gets only the brief tools, and a nothing_new answer stays silent", async () => {
  const t = deps(JSON.stringify({ nothing_new: true, summary: "", items: [] }));
  const res = await runReadonlyBrief({ person: ADULT, trigger: { kind: "schedule" } }, t.d);
  expect(res).toMatchObject({ status: "ran", notified: false });
  expect(t.notified).toEqual([]);
  expect(t.input().askAllowed).toBe(false);
  expect(t.input().tools).toEqual([...BRIEF_TOOLS]);
});

test("a run with something new sends one brief.ready", async () => {
  const t = deps(JSON.stringify({ nothing_new: false, summary: "A parcel is on its way.", items: [] }));
  const res = await runReadonlyBrief({ person: ADULT, trigger: { kind: "schedule" } }, t.d);
  expect(res).toMatchObject({ status: "ran", notified: true });
  expect(t.notified).toEqual(["brief.ready"]);
});

test("an answer that is not the schema is a failure with one brief.failed, never a raw note", async () => {
  const t = deps("Hello! Here is a chatty note with no schema.");
  const res = await runReadonlyBrief({ person: ADULT, trigger: { kind: "schedule" } }, t.d);
  expect(res.status).toBe("failed");
  expect(t.notified).toEqual(["brief.failed"]);
  expect(t.texts[0]!.length).toBeGreaterThan(10);
  expect(t.texts[0]).not.toContain("chatty");
});
