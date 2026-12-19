import { z } from "zod";
import type { ToolSpec } from "@/lib/llm";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { isAdultBand } from "@/lib/audience";
import { listInstances, type ConnectorInstance } from "@/lib/connectors/instances";
import type { PersonRow } from "@/types";
import { fetchPaperless, type PaperlessResult } from "./paperless";
import { PAPERLESS_TOOL_ID } from "./ids";
export { PAPERLESS_TOOL_ID } from "./ids";
export const PAPERLESS_ACTIONS = ["search", "read"] as const;
const Args = z.object({ action: z.enum(PAPERLESS_ACTIONS), query: z.string().trim().min(1).max(200).optional(), id: z.number().int().positive().optional() }).strict();
export type PaperlessDeps = { instances?: () => ConnectorInstance[]; fetch?: (instance: ConnectorInstance, action: "search" | "read", value: string | number) => Promise<PaperlessResult> };
export function visiblePaperlessInstances(): ConnectorInstance[] { return listInstances("paperless"); }
export function paperlessAllowed(input: { actor: Pick<PersonRow,"role">; band: string; surface?: string; surfaceClass: string; spoken: boolean; bare: boolean }): boolean { return isAdultBand(input.band) && ["owner","admin","adult"].includes(input.actor.role) && !input.bare && !input.spoken && input.surfaceClass === "written" && input.surface !== "robot" && visiblePaperlessInstances().length > 0; }
export function paperlessToolSpec(): ToolSpec { return { id: PAPERLESS_TOOL_ID, description: "Search household documents or read one document. Use search with a query, or read with a document id.", args: { type: "object", required: ["action"], properties: { action: { type: "string", enum: [...PAPERLESS_ACTIONS] }, query: { type: "string", maxLength: 200 }, id: { type: "integer" } }, additionalProperties: false } }; }
const fail = (callId: string, line: string, status: "failed" | "rejected" = "failed") => outcomeOf({ callId, packageId: PAPERLESS_TOOL_ID, status, via: "tool_call", args: {}, durationMs: 0, errorCode: "paperless_tool", failureKind: status === "rejected" ? "found_nothing" : "unavailable", userMessage: line } as Parameters<typeof outcomeOf>[0]);
export async function runPaperlessTool({ actor, band, args, callId, deps = {} }: { actor: Pick<PersonRow,"id"|"role">; band: string; args: Record<string,unknown>; callId: string; deps?: PaperlessDeps }): Promise<ToolExecutionOutcome> {
  if (!isAdultBand(band) || !["owner","admin","adult"].includes(actor.role)) return fail(callId, "Document search is not available for this speaker.", "rejected");
  const input = Args.safeParse(args); if (!input.success || (input.data.action === "search" ? !input.data.query : input.data.id === undefined)) return fail(callId, "Ask to search documents with a query or read one by its document id.", "rejected");
  const instances = (deps.instances ?? visiblePaperlessInstances)(); if (!instances.length) return fail(callId, "Paperless is not connected.");
  const result = await (deps.fetch ?? fetchPaperless)(instances[0]!, input.data.action, input.data.action === "search" ? input.data.query! : input.data.id!).catch((): PaperlessResult => ({ ok: false, kind: "unreachable" }));
  if (!result.ok) return fail(callId, result.kind === "unauthorized" ? "Paperless could not sign in. Check the token." : result.kind === "unreachable" ? "Home could not reach it. Check that it is on and the address is right." : "Paperless did not return a usable response.");
  const rows = Array.isArray(result.value) ? result.value.slice(0,10) : result.value;
  const text = typeof rows === "string" ? rows : JSON.stringify(rows);
  return outcomeOf({ callId, packageId: PAPERLESS_TOOL_ID, status: "succeeded", via: "tool_call", args: { action: input.data.action }, durationMs: 0, result: { reply: { text }, data: {}, actions: [] } });
}
