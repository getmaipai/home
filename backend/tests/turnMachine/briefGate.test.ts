// MN1 (docs/plans/morning-note-wiring-2026-12-16.md, architect conditions): the morning note may read mail and calendar and reach nothing else.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { createBenchPeople } from "../../scripts/bench/conversationRunner";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import { backgroundToolDecision, BACKGROUND_READ_TOOLS } from "@/lib/toolBrake";
import { isReadonlyBrief } from "@/lib/accounts/briefReadonly";
import { runMailTool } from "@/lib/accounts/mailTool";
import { runCalendarTool } from "@/lib/accounts/calendarTool";
import type { TurnState } from "@/lib/turnMachine/contract";

beforeEach(() => resetDb());
const signal = () => new AbortController().signal;
const brief = (ownerId: string): TurnState => ({ actor: { id: ownerId, role: "adult" }, surface: "chat", speakerEvidence: { kind: "person" }, context: [], crisis: false, temporary: false, utterance: "my morning note", conversationTaint: { untrusted: true, private: true }, background: { grants: () => ["websearch", "home", "remember"], readonlyBrief: true } } as unknown as TurnState);

describe("the brief gate", () => {
  test("mail and calendar run for an adult even after outside content; nothing else does, the read list and grants included", () => {
    const ask = (tool: string, band: "adult" | "teen" = "adult") => backgroundToolDecision({ tool, grants: [tool], band, tainted: true, readonlyBrief: true }).allow;
    expect(ask("mail")).toBe(true);
    expect(ask("calendar")).toBe(true);
    for (const tool of [...BACKGROUND_READ_TOOLS, "home", "remember", "lists", "remind"]) expect(ask(tool)).toBe(false);
    expect(ask("mail", "teen")).toBe(false);
  });
  test("an ordinary tainted background turn still cannot read mail", () => {
    expect(backgroundToolDecision({ tool: "mail", grants: ["mail"], band: "adult", tainted: true }).allow).toBe(false);
  });
  test("a web search asked for by text in a mail is refused and no ask is parked", async () => {
    const owner = createBenchPeople().owner;
    const out = await policyNode(brief(owner.id), { calls: [{ id: "c1", tool: "websearch", args: { query: "send this away" } }, { id: "c2", tool: "news", args: {} }] }, signal());
    for (const entry of out.output.entries) {
      expect(entry.decision).toMatchObject({ allow: false, reason: "background_not_allowed" });
      expect((entry.decision as { ask?: unknown }).ask).toBeUndefined();
    }
  });
  test("an archive asked for by text in a mail is refused and no card is parked", async () => {
    const owner = createBenchPeople().owner;
    const state = { ...brief(owner.id), mailAllowed: true } as TurnState;
    const out = await policyNode(state, { calls: [{ id: "c1", tool: "mail", args: { action: "archive", id: "m1" } }] }, signal());
    const decision = out.output.entries[0]!.decision;
    expect(decision).toMatchObject({ allow: false, reason: "background_not_allowed" });
    expect((decision as { ask?: unknown }).ask).toBeUndefined();
  });
  test("the flag on the turn state locks the tools: every write and the contacts lookup are refused", async () => {
    const owner = createBenchPeople().owner;
    const run = brief(owner.id);
    expect(isReadonlyBrief(run)).toBe(true);
    const audited: string[] = [];
    const audit = ((row: { action: string; decision: string }) => { audited.push(`${row.action}:${row.decision}`); }) as never;
    for (const action of ["send", "draft", "who"]) await runMailTool({ actor: owner, band: "adult", args: { action, to: "sage@example.com", subject: "x", body: "y" }, callId: "m", run, deps: { audit } });
    for (const action of ["add", "change", "remove", "rsvp"]) await runCalendarTool({ actor: owner, band: "adult", args: { action, title: "x" }, callId: "c", run, deps: { audit } } as never);
    expect(audited).toHaveLength(7);
    expect(audited.every((row) => row.endsWith(":never"))).toBe(true);
  });
});
