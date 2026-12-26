// The Claude Code worker's own facts: what the pinned claude-agent-acp adapter really sends, and how Home reads it. The shared ACP flow is lib/codingAcp.ts;
// this file only plugs into its hooks. Every shape here was recorded from the real adapter (tests/fixtures/acp-claude/*.ndjson are those recordings).
// Home drives the unmodified `claude` program the person signed into on this computer. It never offers a sign-in, and never holds, reads or copies a login.
import type { AcpClient } from "@/lib/codingAcpClient";
import { AcpError } from "@/lib/codingAcpClient";
import type { AcpWorkerHooks } from "@/lib/codingAcp";
import { acpChoicesOf, recordAcpChoices, type AcpChoices } from "@/lib/codingOutside";
import { CodingTurnError } from "@/lib/codingTurns";

/** The adapter's config option ids. Claude Code has no `models` list on `session/new`: the model is a config option like effort. */
export const CLAUDE_OPTION = { model: "model", effort: "effort", mode: "mode" } as const;

/**
 * Home's session level to the adapter's permission mode.
 * The adapter stays in `default` ("Manual": it asks before every change) for every level but Plans only, so each command and file change
 * reaches Home's own brake, which decides by the session's level: Asks first shows the card, Edits by itself answers file changes itself,
 * Works alone follows its own rules. `auto`, `acceptEdits` and `bypassPermissions` are never used: they would act with no ask.
 */
/** What "send now" does for Claude Code, said plainly (the adapter can queue prompts itself, but Home starts one program per turn and keeps its own queue). */
export const CLAUDE_SEND_NOW = "Claude Code takes one message at a time here: send now stops the run at its next finished step and sends your message on the same session.";

export function claudeModeFor(homeMode: string | null | undefined): "default" | "plan" { return homeMode === "plan" ? "plan" : "default"; }

type Option = { id?: unknown; currentValue?: unknown; options?: { value?: unknown; name?: unknown }[] };
const optionOf = (configOptions: unknown, id: string): Option | null => (Array.isArray(configOptions) ? (configOptions as Option[]).find((o) => o?.id === id) ?? null : null);
const valuesOf = (option: Option | null): { id: string; name: string }[] => (Array.isArray(option?.options) ? option!.options! : []).map((v) => ({ id: String(v?.value ?? ""), name: String(v?.name ?? v?.value ?? "") })).filter((v) => v.id);

/** The models and effort levels the signed-in `claude` offers, with what is selected now, read from the adapter's `configOptions` (never a list kept in Home). */
export function claudeChoicesOf(configOptions: unknown): AcpChoices & { current: { model: string | null; effort: string | null } } {
  const model = optionOf(configOptions, CLAUDE_OPTION.model); const effort = optionOf(configOptions, CLAUDE_OPTION.effort);
  const efforts = valuesOf(effort).map((v) => v.id);
  return { models: valuesOf(model), efforts: efforts.length ? [{ id: CLAUDE_OPTION.effort, values: efforts }] : [], current: { model: typeof model?.currentValue === "string" ? model.currentValue : null, effort: typeof effort?.currentValue === "string" ? effort.currentValue : null } };
}

/** The first answer of a session can start with the program's own "Remote Control" status line; it is not part of the answer. */
export function stripClaudeBanner(text: string): string { return text.replace(/^\s*Remote Control (connected|failed|disconnected)[^\n]*\n?/i, ""); }

/** Limit windows Claude Code reports. Only the weekly one is shown; a five hour window is not reported by the adapter in normal use, so that meter stays hidden. */
export const CLAUDE_LIMIT_LABEL: Record<string, string> = { seven_day: "Weekly limit", seven_day_opus: "Weekly limit (Opus)", seven_day_sonnet: "Weekly limit (Sonnet)", five_hour: "5 hour limit" };

/** True when a usage update says the plan's limit is used up (the adapter's `_claude/rateLimit.status` is anything but allowed). */
export function claudeLimitReached(update: unknown): boolean {
  const status = (update as any)?._meta?.["_claude/rateLimit"]?.status;
  return typeof status === "string" && status !== "allowed" && status !== "allowed_warning";
}

/** The share of the context window in use, 0 to 100, from the adapter's `usage_update {used, size}`. */
export function claudeContextPercent(meter: { used: number; size: number } | null | undefined): number | null {
  return meter && meter.size > 0 ? Math.min(100, Math.max(0, Math.round((meter.used / meter.size) * 100))) : null;
}
/** What the person reads as the window fills. Claude Code shortens its own memory of earlier work when it runs out of room; Home only says so. */
export function claudeContextNote(meter: { used: number; size: number } | null | undefined): string | null {
  const percent = claudeContextPercent(meter);
  if (percent === null || percent < 80) return null;
  return percent >= 95
    ? "This session is almost out of room. Claude Code will shorten its memory of the earlier work and carry on. Start a new session if it loses track."
    : "This session is getting long. Claude Code will shorten its memory of the earlier work when it runs out of room.";
}

/** A failed turn as the person should read it (the reason code only; the sentence is lib/codingFailureCopy.ts). The adapter's text is inspected, never stored or shown. */
export function claudeFailureOf(error: unknown, stderrTail = ""): CodingTurnError | null {
  const message = error instanceof Error ? error.message : String(error);
  const text = `${message} ${stderrTail}`;
  if ((error instanceof AcpError && error.code === -32000) || /authentication required|not logged in|please run \/login|invalid api key|oauth token (has )?expired|401/i.test(text)) return new CodingTurnError("outside_login");
  // -32003 is the adapter's "Quota exceeded": the plan's limit rejected the turn (its source, quota-status.js; not seen live, the limit was never reached in a check).
  if ((error instanceof AcpError && error.code === -32003) || /usage limit|limit reached|quota exceeded|out of extra usage/i.test(text)) return new CodingTurnError("outside_quota");
  if (/could not start|ENOENT|not found: claude|unsupported (protocol )?version|incompatible/i.test(text)) return new CodingTurnError("outside_version");
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|connection error|unable to connect|socket hang up|network|offline|getaddrinfo/i.test(text)) return new CodingTurnError("outside_network");
  return null;
}

/**
 * The program can publish a new session to the person's claude.ai account for remote steering ("Remote Control") when their own setting, or a rollout
 * they never chose, says so. A session Home starts stays in the home: Home sends the adapter's own `/remote-control off` before the person's first words.
 * The adapter handles that command itself (no model call, no usage). It refuses while the connection is still being made, so it is tried a few times.
 */
export async function turnRemoteControlOff(client: AcpClient, sessionId: string, tries = 8, waitMs = 750): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try { await client.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "/remote-control off" }] }, 30_000); return true; }
    catch (error) {
      // A failure with a known reason (not signed in, limit reached) ends the turn here: the person's own message is never sent after it.
      if (claudeFailureOf(error)) throw error;
      if (!(error instanceof AcpError) || error.code !== -32600) return false;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  return false;
}

export interface ClaudeHookDeps {
  /** The person's model choice for the session; null keeps the program's own default. */
  modelOf?(sessionId: string): string | null | undefined;
  /** Home's level for the session (plan, ask, auto_edit, unattended). */
  modeOf?(sessionId: string): string | null | undefined;
  /** The wait between tries of the Remote Control off command (tests shorten it). */
  remoteControlWaitMs?: number;
}

/** The hooks the shared ACP agent calls for the Claude Code worker. */
export function claudeCodeHooks(deps: ClaudeHookDeps = {}): AcpWorkerHooks {
  const set = async (client: AcpClient, sessionId: string, configId: string, value: string): Promise<unknown> => ((await client.request<{ configOptions?: unknown }>("session/set_config_option", { sessionId, configId, value }, 20_000))?.configOptions ?? null);
  return {
    async onSessionReady(client, acpId, ctx) {
      // The mode is always set (the program's own default is `auto`, which acts with no ask); its answer carries every option's list and current value.
      let options = await set(client, acpId, CLAUDE_OPTION.mode, claudeModeFor(deps.modeOf?.(ctx.sessionId)));
      const model = deps.modelOf?.(ctx.sessionId);
      // The model is a config option on this adapter. A model it does not offer fails the turn plainly instead of running on another one.
      if (model) {
        const offered = claudeChoicesOf(options).models;
        if (offered.length && !offered.some((m) => m.id === model)) throw new CodingTurnError("outside_version");
        if (claudeChoicesOf(options).current.model !== model) options = await set(client, acpId, CLAUDE_OPTION.model, model);
      }
      await turnRemoteControlOff(client, acpId, 8, deps.remoteControlWaitMs ?? 750);
      const found = claudeChoicesOf(options);
      if (found.models.length || found.efforts.length) recordAcpChoices(ctx.sessionId, { models: found.models, efforts: found.efforts.length ? found.efforts : acpChoicesOf(ctx.sessionId)?.efforts ?? [] });
    },
    mapError: (error, stderrTail) => claudeFailureOf(error, stderrTail),
  };
}
