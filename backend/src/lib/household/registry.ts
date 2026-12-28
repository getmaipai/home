// HOUSEHOLD-TOOLS-00: the one seam every household service tool (photos, media, camera events, family files, places,
// printer) plugs into. A tool is one entry here: its gate, spec, runner and which actions only read. The turn machine
// wires the registry once (offer gate, spec, dispatch, policy), so a new service adds a module and one array line.
// Rule 1 (2026-12-07 amendment): each tool is one `action` enum, offered only when the household linked the service and
// the person's role and age allow it; the cap of 16 offered tools holds; each tool has its own bench row.
import { createHash } from "node:crypto";
import type { ToolSpec } from "@/lib/llm";
import { outcomeOf, type FailureKind, type ToolExecutionOutcome } from "@/lib/turnContext";
import type { PersonRow } from "@/types";
import type { RunTaint } from "@/lib/accounts/taint";
import { isAdultBand, isGuestRole } from "@/lib/audience";

/** What a gate sees of the turn: who is speaking and on what surface. Same fields the account tools' gates take. */
export type HouseholdGateInput = {
  actor: Pick<PersonRow, "id" | "role">;
  band: string;
  surface?: string;
  surfaceClass: string;
  spoken: boolean;
  bare: boolean;
  /** A temporary (or ephemeral) chat. */
  temporary?: boolean;
};

export type HouseholdRunInput = {
  actor: Pick<PersonRow, "id" | "role">;
  band: string;
  args: Record<string, unknown>;
  callId: string;
  run: object;
  context: readonly { source: string }[];
  conversationTaint?: RunTaint;
  turnId?: string;
  /** True for the call the person just said yes to (an id the engine built as `resumed:`). */
  approved: boolean;
};

export type HouseholdRun = { outcome: ToolExecutionOutcome; parked?: { prompt: string } };

export interface HouseholdTool {
  id: string;
  /** The bench row that measures this tool's offer and calls (rule 1). */
  benchRow: string;
  /** The closed list of `action` values; the audit row takes the action name only from here. */
  actions: readonly string[];
  /** The subset of actions that change nothing. Everything else is side-effecting in the policy node. */
  readActions: readonly string[];
  /** Offer gate: role, age band, surface and "the household linked the service". Never reads the person's wording. */
  allowed(input: HouseholdGateInput): boolean;
  spec(input: { actor: Pick<PersonRow, "id" | "role">; band: string }): ToolSpec;
  run(input: HouseholdRunInput): Promise<HouseholdRun>;
}

/** Roles that may use any household tool at all. Each tool narrows this further (adult only for locks, cameras). */
export function householdSurfaceOk(input: HouseholdGateInput): boolean {
  if (input.bare || input.spoken || input.surfaceClass !== "written" || input.surface === "robot") return false;
  return !isGuestRole(input.actor.role) && input.actor.role !== "unknown" && input.actor.role !== "";
}

export function isAdultBandName(band: string): boolean { return isAdultBand(band); }

/** A failed or refused tool call, with one plain sentence for the person. */
export function householdFail(toolId: string, callId: string, line: string, failureKind: FailureKind, status: "failed" | "rejected", action: string): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: toolId, status, via: "tool_call", args: { action }, durationMs: 0, errorCode: "household_tool", failureKind, userMessage: line } as Parameters<typeof outcomeOf>[0]);
}

/** A good read or write. `taint` rides in the data so stampAccountRead can mark the chat. */
export function householdOk(toolId: string, callId: string, text: string, action: string, data: Record<string, unknown>): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: toolId, status: "succeeded", via: "tool_call", args: { action }, durationMs: 0, result: { reply: { text }, data, actions: [] } });
}

/** Rule 4: an older household result is stored as a cleared stub: no names, titles or captions, only how many rows came back. */
export function householdStubOutcome(outcome: ToolExecutionOutcome): ToolExecutionOutcome {
  const data = outcome.result?.data as { rows?: unknown } | undefined;
  const sourceCount = Array.isArray(data?.rows) ? data.rows.length : 1;
  const reply = { ...(outcome.result?.reply ?? {}), text: JSON.stringify({ results_cleared: true, source_count: sourceCount }) };
  const result = outcome.result === undefined ? undefined : { ...outcome.result, reply };
  if (result !== undefined) delete result.data;
  const action = (outcome.args as { action?: unknown } | undefined)?.action;
  return { ...outcome, ...(typeof action === "string" ? { args: { action } } : {}), ...(result === undefined ? {} : { result }) };
}

const used = new WeakMap<object, Map<string, number>>();

/** Counts one call against this run's allowance for one tool; true while the allowance holds. A run object is one turn. */
export function spendHouseholdCall(run: object, toolId: string, limit: number): boolean {
  let counts = used.get(run);
  if (counts === undefined) { counts = new Map(); used.set(run, counts); }
  const next = (counts.get(toolId) ?? 0) + 1;
  if (next > limit) return false;
  counts.set(toolId, next);
  return true;
}

/** One cell of a result line: whitespace folded, cut short. The caller redacts other people's words first. */
export function householdCell(value: unknown, max = 80): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

const PARKED_TTL_MS = 15 * 60_000;
const parked = new Map<string, { expiresAt: number; label: string }>();
const claimKey = (toolId: string, personId: string, args: Record<string, unknown>): string => `${toolId}|${personId}|${createHash("sha256").update(JSON.stringify(args)).digest("hex")}`;

/** Remembers an ask the person has yet to answer. The resumed turn is a new run object, so the ask is kept module-side, keyed by tool, person and the exact arguments. */
export function parkHouseholdCall(toolId: string, personId: string, args: Record<string, unknown>, label: string, now: number): void {
  parked.set(claimKey(toolId, personId, args), { expiresAt: now + PARKED_TTL_MS, label });
}

/** Takes the parked ask for these exact arguments: its label while it is fresh, otherwise null. A claim is single use. */
export function claimHouseholdCall(toolId: string, personId: string, args: Record<string, unknown>, now: number): string | null {
  const key = claimKey(toolId, personId, args);
  const hit = parked.get(key);
  parked.delete(key);
  return hit !== undefined && hit.expiresAt >= now ? hit.label : null;
}

/** Test hook: forget every parked ask. */
export function __resetHouseholdParkedForTests(): void { parked.clear(); }
