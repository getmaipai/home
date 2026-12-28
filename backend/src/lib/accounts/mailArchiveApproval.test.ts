/** Archiving expired mail right after a search: it still takes a yes that names the message, and the yes works on resume. */
import { afterEach, beforeEach, expect, test } from "bun:test";

import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { resetDb } from "../../../tests/reset-db";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import type { TurnState } from "@/lib/turnMachine/contract";
import { runMailTool } from "./mailTool";
import type { MailSession } from "./mailSession";
import { __resetRunMemoryForTests } from "./runMemory";
import { linkAccount } from "./store";

beforeEach(() => resetDb());
afterEach(() => resetDb());

test("archive after a search in the same turn asks by name, and the yes is allowed on the resumed turn", async () => {
  const owner = createBenchPeople().owner;
  linkAccount(owner.id, { provider: "icloud", account: "sage@example.com", label: "Mail", auth: "password", verbs: ["mail_read", "mail_send"], secret: "secret-xyz", provenance: "Linked in Settings" });
  const session = { async search() { return [{ id: "u1", from: "shop@example.com", subject: "Sale ended", date: "2026-12-01", unread: false }]; }, async close() {} } as unknown as MailSession;
  const base = { actor: owner, surface: "chat", context: [], crisis: false, temporary: false, conversationId: "archive-chat", utterance: "archive the expired sale mail", mailAllowed: true };
  const state = { ...base, outcomes: [] } as unknown as TurnState;
  const found = await runMailTool({ actor: owner, band: "adult", args: { action: "search" }, callId: "s1", run: state, deps: { openSession: () => Promise.resolve(session) } });
  state.outcomes!.push(found);
  const abort = new AbortController().signal;

  const asked = await policyNode(state, { calls: [{ id: "c1", tool: "mail", args: { action: "archive", id: "m1" } }] }, abort);
  const decision = asked.output.entries[0]!.decision;
  expect(decision).toMatchObject({ allow: false, reason: "confirm_needed" });
  expect((decision as { ask: { prompt: string } }).ask.prompt).toContain("shop@example.com");
  expect((decision as { ask: { prompt: string } }).ask.prompt).toContain("Sale ended");

  // The other writes stay closed after a mail read.
  const draft = await policyNode(state, { calls: [{ id: "c2", tool: "mail", args: { action: "draft", to: ["quill@example.com"], subject: "Hi", body: "Hi" } }] }, abort);
  expect(draft.output.entries[0]!.decision).toMatchObject({ allow: false, reason: "not_available" });

  // The resumed turn is a new run with no outcomes of its own.
  const resumedState = { ...base, outcomes: [] } as unknown as TurnState;
  // The card stores the arguments it asked about, with a mark of the message it named.
  const args = { ...asked.output.entries[0]!.proposal.request.args };
  expect(typeof args.message).toBe("string");
  const preConfirmed = { kind: "side_effecting" as const, request: { tool: "mail", args: { ...args }, callId: "resumed:c1" } };
  const resumed = await policyNode(resumedState, { calls: [{ id: "resumed:c1", tool: "mail", args: { ...args } }], preConfirmed }, abort);
  expect(resumed.output.entries[0]!.decision).toEqual({ allow: true });

  // An id no search in this chat returned is never offered.
  const made = await policyNode(resumedState, { calls: [{ id: "c3", tool: "mail", args: { action: "archive", id: "m9" } }] }, abort);
  expect(made.output.entries[0]!.decision).toMatchObject({ allow: false, reason: expect.not.stringMatching("confirm_needed") });
});

test("a yes on an old card does not archive the message that took over its short id", async () => {
  const owner = createBenchPeople().owner;
  linkAccount(owner.id, { provider: "icloud", account: "sage@example.com", label: "Mail", auth: "password", verbs: ["mail_read", "mail_send"], secret: "secret-xyz", provenance: "Linked in Settings" });
  const holding = (id: string, subject: string) => ({ async search() { return [{ id, from: "shop@example.com", subject, date: "2026-12-01", unread: false }]; }, async close() {} }) as unknown as MailSession;
  const base = { actor: owner, surface: "chat", context: [], crisis: false, temporary: false, utterance: "archive it", mailAllowed: true };
  const state = { ...base, conversationId: "stale-card", outcomes: [] } as unknown as TurnState;
  await runMailTool({ actor: owner, band: "adult", args: { action: "search" }, callId: "s1", run: state, deps: { openSession: () => Promise.resolve(holding("u1", "Sale ended")) } });
  const abort = new AbortController().signal;
  const asked = await policyNode(state, { calls: [{ id: "c1", tool: "mail", args: { action: "archive", id: "m1" } }] }, abort);
  const args = { ...asked.output.entries[0]!.proposal.request.args };

  // A hub restart or half an hour idle loses the short ids, so the next search hands m1 to a different message.
  __resetRunMemoryForTests();
  const later = { ...base, conversationId: "stale-card", outcomes: [] } as unknown as TurnState;
  await runMailTool({ actor: owner, band: "adult", args: { action: "search" }, callId: "s2", run: later, deps: { openSession: () => Promise.resolve(holding("u2", "Your tax form")) } });

  const preConfirmed = { kind: "side_effecting" as const, request: { tool: "mail", args: { ...args }, callId: "resumed:c1" } };
  const resumed = await policyNode(later, { calls: [{ id: "resumed:c1", tool: "mail", args: { ...args } }], preConfirmed }, abort);
  expect(resumed.output.entries[0]!.decision).toMatchObject({ allow: false, say: expect.stringContaining("out of date") });
});
