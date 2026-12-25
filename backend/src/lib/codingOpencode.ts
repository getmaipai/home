// CODE-AGENT-01 (slice three): the OpenCode driver. It runs `opencode run --format json` inside the session's sandbox (lib/codingSandbox.ts exec), pointed at
// the household coding gateway with the session's key and tier, and turns what it prints into the bridge's events (lib/codingBridge.ts). Stop and the wall-clock
// budget abort the turn's signal, which ends the exec. UNVERIFIED AGAINST A REAL OPENCODE: the event field names below follow OpenCode's JSON run output as
// documented, and an event this mapper does not know is skipped, never guessed. Home maps no tier to a model (rule E): the tier travels as a header on the
// provider block and the gateway/Stack resolve the slot; the gateway does not read that header yet (see the slice notes).
//
// Approvals, per action where `opencode run` allows it (it cannot ask mid-run): in Ask mode a turn starts with edits and commands off. When OpenCode reports a
// tool refused for permission, the driver records the action (a command or a file path), lets the run finish, then asks the brake for that one action; each
// "allow" turns that permission on and the run continues (`--continue`) at most MAX_ROUNDS times. So the person is asked about the command or file the agent
// actually wanted, not about a whole turn. Auto edit asks the brake once up front (a command after outside content asks); plan never writes. Network fetches are
// always off (the sandbox has no network and a new host is the person's click). Truly mid-run asks need OpenCode's server mode, which needs a port to the sandbox.
import { modelTrouble } from "@/lib/codingModelTrouble";
import { CodingTurnError, type CodingAgent, type CodingTurnResult } from "@/lib/codingTurns";
import type { AgentEvent, CodingHost } from "@/lib/codingBridge";
import type { ExecSandbox } from "@/lib/codingSandbox";
import { readCodingTranscriptForTurn } from "@/lib/codingTurnTranscript";
import { codingWindow } from "@/lib/codingContext";
import { codingInstructions } from "@/lib/codingInstructions";
import { codingVoiceFor } from "@/lib/codingVoice";
import { guardPrompt, agentContextTokens, agentEnv, AGENT_CONTEXT_TOKENS, AGENT_MAX_OUTPUT_TOKENS } from "@/lib/codingAgentDefaults";
import { noteForNewSession } from "@/lib/codingProjectNotes";
import { projectKeyOf } from "@/lib/codingProjectKey";

import type { Tier } from "@/lib/tiers";

export const MAX_ARG_CHARS = 100_000;
export const GATEWAY_MODEL = "coding";

/** One run of the agent somewhere else than the hub's sandbox (a paired computer). */
/** A paired computer asks for each action while it runs (PC-GRANTS-01); `permit` is the turn's brake. */
export type RunRound = (input: { sessionId: string; message: string; continued: boolean; config: string; signal: AbortSignal; onLine: (line: string) => void; permit: CodingHost["permit"] }) => Promise<{ exit: number | null; stderrTail: string }>;

export interface OpenCodeDeps {
  /** The hub's sandbox. Absent when `runRound` runs the agent. */
  sandbox?: ExecSandbox;
  runRound?: RunRound;
  /** The gateway's address as the sandbox sees it (host-only network), e.g. `http://192.0.2.1:3000/code/v1`; null when not configured. */
  gatewayUrl: (sessionId?: string) => string | null;
  /** The session-scoped key the agent presents to the gateway; null when none can be made. Never logged, never stored in a record. */
  /** Whether session keys can be made at all; false keeps every turn from starting (nothing would be able to reach the gateway). */
  canMintKeys: () => boolean;
  sessionKey: (input: { personId: string; sessionId: string; tier: Tier }) => Promise<string | null>;
}

/** What the agent is told it is in (verified against OpenCode 1.19.6: `agent.build.prompt` replaces the stock prompt, which says nothing about this sandbox). */
export const SANDBOX_PROMPT = codingInstructions();

/** W2-A: the OpenCode config lives in the sandbox's /tmp, never in /workspace, so it can not show up as a change in the person's project. */
export const OPENCODE_CONFIG_HOME = "/tmp/maipai-config";
export const OPENCODE_TOOL_DIR = `${OPENCODE_CONFIG_HOME}/opencode/tool`;
/** The ask_person custom tool (W2-A), written into the sandbox's OpenCode config dir before the run. OpenCode loads it from `<XDG_CONFIG_HOME>/opencode/tool/ask_person.ts`; the name is the file name. No package import works in the sandbox (no network), so it is a plain default export. Each key of `args` is one parameter (not a whole JSON schema), and OpenCode requires all of them. */
export const ASK_PERSON_TOOL = [
  "export default {",
  "  description: \"Ask the person one question with numbered options when a fact only they have is missing. Then stop and wait for their answer.\",",
  "  args: {",
  "    question: { type: \"string\", description: \"The question, one short sentence.\" },",
  "    options: { type: \"array\", items: { type: \"string\" }, description: \"Two to nine short options the person can pick between.\" },",
  "    suggested: { type: \"number\", description: \"The 1-based number of the option you would pick, when one is clearly better, else 0.\" },",
  "  },",
  "  async execute(input) {",
  "    return \"Question sent to the person. Stop here and wait for their answer; it arrives as your next message.\";",
  "  },",
  "};",
].join("\n");
/** W2-I: the request_review custom tool. It returns at once, so the turn carries on while the person looks. */
export const REQUEST_REVIEW_TOOL = [
  "export default {",
  "  description: \"Ask the person for a look at what you have done so far, then carry on working without waiting.\",",
  "  args: {",
  "    summary: { type: \"string\", description: \"One short sentence on what to look at.\" },",
  "  },",
  "  async execute(input) {",
  "    return \"Noted. Keep working.\";",
  "  },",
  "};",
].join("\n");
/** AV7: the save_project_note custom tool. It returns at once; the bridge saves the note for the next session in this project. */
export const SAVE_PROJECT_NOTE_TOOL = [
  "export default {",
  "  description: \"Save one short note about where this project stands, for the next session in it. Replaces the earlier note.\",",
  "  args: {",
  "    text: { type: \"string\", description: \"The note itself, one or two short sentences.\" },",
  "  },",
  "  async execute(input) {",
  "    return \"Noted.\";",
  "  },",
  "};",
].join("\n");
// Custom tools make OpenCode install `@opencode-ai/plugin` from npm before the first model call. The sandbox has no network, so each turn waited about two
// minutes for that to fail. It skips the install when node_modules exists and the lock names every declared package; the tools import nothing.
const PLUGIN_STUB = JSON.stringify({ dependencies: { "@opencode-ai/plugin": "*" } });
const PLUGIN_LOCK_STUB = JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { "@opencode-ai/plugin": "*" } } } });
const OPENCODE_DIR = `${OPENCODE_CONFIG_HOME}/opencode`;
/** Writes the tool files into the sandbox before the run (a heredoc keeps the content verbatim; the delimiter never appears in it). */
export const ASK_PERSON_SETUP_SCRIPT = `mkdir -p ${OPENCODE_TOOL_DIR} ${OPENCODE_DIR}/node_modules && printf '%s' '${PLUGIN_STUB}' > ${OPENCODE_DIR}/package.json && printf '%s' '${PLUGIN_LOCK_STUB}' > ${OPENCODE_DIR}/package-lock.json && cat > ${OPENCODE_TOOL_DIR}/ask_person.ts <<'MAIPAI_ASK_PERSON_EOF'\n${ASK_PERSON_TOOL}\nMAIPAI_ASK_PERSON_EOF\ncat > ${OPENCODE_TOOL_DIR}/request_review.ts <<'MAIPAI_REQUEST_REVIEW_EOF'\n${REQUEST_REVIEW_TOOL}\nMAIPAI_REQUEST_REVIEW_EOF\ncat > ${OPENCODE_TOOL_DIR}/save_project_note.ts <<'MAIPAI_SAVE_PROJECT_NOTE_EOF'\n${SAVE_PROJECT_NOTE_TOOL}\nMAIPAI_SAVE_PROJECT_NOTE_EOF`;

export function openCodeConfig(input: { gatewayUrl: string; key: string; tier: Tier; allowEdit: boolean; allowBash: boolean; readOnly?: boolean; contextTokens?: number; voice?: string | null; mode?: string }): string {
  // "deny" hides a tool from the model altogether (the model then says it has no such tool and prints the script); "ask" keeps it visible and `opencode run` refuses the call
  // with "rejected permission", which is how a per-action ask starts. Only plan mode (read-only) uses "deny".
  const rule = (allowed: boolean) => (allowed ? "allow" : input.readOnly ? "deny" : "ask");
  return JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    autoupdate: false, share: "disabled", enabled_providers: ["maipai"], small_model: `maipai/${GATEWAY_MODEL}`,
    model: `maipai/${GATEWAY_MODEL}`,
    provider: { maipai: { npm: "@ai-sdk/openai-compatible", name: "MaiPai", options: { baseURL: input.gatewayUrl, apiKey: input.key, headers: { "x-maipai-coding-tier": input.tier } }, models: { [GATEWAY_MODEL]: { name: "Coding", limit: { context: input.contextTokens ?? AGENT_CONTEXT_TOKENS, output: AGENT_MAX_OUTPUT_TOKENS } } } } },
    // No separate title request: on one model slot it would run a whole extra completion ahead of the answer; the app titles sessions itself. No model-list fetch either (no network in the sandbox).
    agent: { title: { disable: true }, build: { prompt: input.voice ? `${input.mode === "measure_first" ? codingInstructions({ mode: input.mode }) : SANDBOX_PROMPT}\n${input.voice}` : input.mode === "measure_first" ? codingInstructions({ mode: input.mode }) : SANDBOX_PROMPT } },
    permission: { edit: rule(input.allowEdit), bash: rule(input.allowBash), webfetch: "deny" },
  });
}

/** One JSON line of OpenCode's run output to bridge events and token counts. Unknown shapes give nothing. */
export type BlockedAction = { effect: "file_write" | "command"; detail: { command?: string; path?: string } };
const PERMISSION_ERROR = /permission|denied|rejected|not allowed|disabled/i;
/** The model may send a list as a list or as its JSON text (OpenCode 1.19.6 does the latter for a custom tool). */
function stringList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try { const parsed: unknown = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

export function mapOpenCodeEvent(raw: unknown): { events: AgentEvent[]; tokens?: { input: number; output: number }; blocked?: BlockedAction } {
  const e = raw as { type?: unknown; part?: Record<string, unknown> } | null;
  if (!e || typeof e !== "object" || !e.part || typeof e.part !== "object") return { events: [] };
  const part = e.part as { text?: unknown; tool?: unknown; state?: { output?: unknown; input?: Record<string, unknown>; error?: unknown; metadata?: { exit?: unknown }; status?: unknown; time?: { start?: number; end?: number } }; tokens?: { input?: unknown; output?: unknown } };
  if (e.type === "text" && typeof part.text === "string") return { events: [{ kind: "text", text: part.text }] };
  if (e.type === "step_finish" && part.tokens) return { events: [], tokens: { input: Number(part.tokens.input) || 0, output: Number(part.tokens.output) || 0 } };
  if (e.type === "tool_use" && typeof part.tool === "string") {
    const input = part.state?.input ?? {};
    if (part.state?.status !== "completed" && part.state?.status !== "error") return { events: [] };
    if (part.state?.status === "error" && typeof part.state.error === "string" && PERMISSION_ERROR.test(part.state.error)) {
      if (part.tool === "bash") return { events: [], blocked: { effect: "command", detail: { command: String(input.command ?? "") } } };
      if (part.tool === "edit" || part.tool === "write" || part.tool === "patch") return { events: [], blocked: { effect: "file_write", detail: { path: String(input.filePath ?? input.path ?? "") } } };
    }
    switch (part.tool) {
      case "bash": {
        const exit = typeof part.state?.metadata?.exit === "number" ? part.state.metadata.exit : part.state?.status === "completed" ? 0 : 1;
        const t = part.state?.time; const duration = t?.start !== undefined && t.end !== undefined ? Math.max(0, t.end - t.start) : 0;
        return { events: [{ kind: "command", command: String(input.command ?? ""), exit_code: exit, duration_ms: duration, ...(typeof part.state?.output === "string" ? { output: part.state.output } : {}) }] };
      }
      case "edit": case "write": case "patch": return { events: [{ kind: "file_write", path: String(input.filePath ?? input.path ?? "") }] };
      case "todowrite": {
        const todos = Array.isArray(input.todos) ? input.todos as { content?: unknown; status?: unknown }[] : [];
        return { events: [{ kind: "plan", items: todos.map((t) => ({ text: String(t.content ?? ""), done: t.status === "completed" })) }] };
      }
      case "webfetch": return { events: [{ kind: "external_read" }] };
      case "ask_person": {
        // W2-A: a completed ask_person call becomes the bridge's question event. Invalid input gives no event.
        const question = typeof input.question === "string" ? input.question.trim() : "";
        const options = stringList(input.options).map((o) => String(o).trim()).filter(Boolean);
        if (!question || options.length < 2 || options.length > 9) return { events: [] };
        // AV3: an optional suggested answer (1-based). Kept only when it is a whole number within the option range; anything else is dropped.
        const suggestedRaw = Number(input.suggested);
        const suggested = Number.isInteger(suggestedRaw) && suggestedRaw >= 1 && suggestedRaw <= options.length ? suggestedRaw : undefined;
        return { events: [{ kind: "question", question, options, ...(suggested !== undefined ? { suggested } : {}) }] };
      }
      case "request_review": {
        // W2-I: a completed request_review call becomes the bridge's review event. The turn keeps running.
        const summary = typeof input.summary === "string" ? input.summary.trim() : "";
        if (!summary) return { events: [] };
        return { events: [{ kind: "review", summary }] };
      }
      case "save_project_note": {
        // AV7: a completed save_project_note call becomes the bridge's project note event. Empty text gives no event.
        const text = typeof input.text === "string" ? input.text.trim() : "";
        if (!text) return { events: [] };
        return { events: [{ kind: "project_note", text }] };
      }
      default: return { events: [] };
    }
  }
  return { events: [] };
}

export const MAX_ROUNDS = 3;
/** What OpenCode prints when it cannot reach the gateway at all (refused, reset, timed out, no route, an empty reply): a different fault from the agent itself failing. */
const GATEWAY_DOWN = /ECONNREFUSED|ConnectionRefused|Unable to connect|ECONNRESET|socket connection was closed|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|fetch failed|empty reply|Cannot connect to API/i;
/** A refused step is not retried by itself: told only to continue, a model went on to run a file it had never written (dev hub, 2026-12-17), so the allowed steps are named. */
export function continueMessage(refused: readonly { effect: "file_write" | "command"; detail: Record<string, unknown> }[]): string {
  const steps = refused.map((r) => (r.effect === "file_write" ? `write the file ${String(r.detail.path ?? "")}` : `run the command ${String(r.detail.command ?? "")}`).slice(0, 500));
  return ["You now have the permission you asked for. What was refused did not happen: do it now, then continue the task.", ...steps.map((step) => `- ${step}`)].join("\n");
}
/** AV1: a run that stopped on a tool's result has told the person nothing, so it is asked once to close the turn. */
const CLOSING_MESSAGE = "Tell me in a few sentences what happened, anything you got wrong, and the next step. Do not run anything.";

const voiceFor = (personId: string): string | null => {
  const person = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  return person ? codingVoiceFor(person) : null;
};

export function createOpenCodeAgent(deps: OpenCodeDeps): CodingAgent {
  return {
    ready: () => (!deps.gatewayUrl() ? "Code sessions are not set up on this home yet: the coding gateway address for sandboxes is missing. Ask an admin to finish the Coding setup in Settings."
      : !deps.canMintKeys() ? "Code sessions cannot sign in to the coding gateway yet. Try again after the next update." : null),
    async runTurn(input): Promise<CodingTurnResult> {
      const { host, signal } = input;
      const row = sessionById(input.sessionId);
      if (!row) throw new Error("session_missing");
      const gateway = deps.gatewayUrl(input.sessionId); if (!gateway) throw new Error("gateway_missing");
      if (input.message.length > MAX_ARG_CHARS) throw new Error("message_too_long");
      // Ask mode starts with nothing granted and asks per action; auto edit asks the brake once; plan grants nothing.
      const granted = row.mode === "auto_edit" && !deps.runRound ? await permissions(host, row.mode) : { edit: false, bash: false };
      if (signal.aborted) return {};
      const key = await deps.sessionKey({ personId: row.personId, sessionId: row.id, tier: input.tier });
      if (!key) throw new Error("no_session_key");
      const transcript = readCodingTranscriptForTurn(row.personId, row.id);
      const hadEarlier = transcript.filter((m) => m.role === "user").length > 1;
      const compaction = transcript.findLast((m) => m.parts.some((p) => p.type === "compaction"));
      const marker = compaction?.parts.find((p) => p.type === "compaction");
      const compacted = marker?.type === "compaction";
      // AV7: a new session of a project that already has a saved note starts with that note ahead of the first message.
      const projectKey = projectKeyOf(row.repo as { kind?: string; path?: string | null; url?: string | null } | null | undefined);
      const carriedNote = !hadEarlier && projectKey ? noteForNewSession(row.personId, projectKey) : null;
      let tokensIn = 0; let tokensOut = 0;
      let lastKind: string | null = null; let closing = false; let allowed: BlockedAction[] = [];
      for (let round = 0; round < MAX_ROUNDS + (closing ? 1 : 0); round++) {
        const blocked: BlockedAction[] = [];
        const continued = compacted ? round > 0 : hadEarlier || round > 0;
        const kept = compacted ? transcript.filter((m) => m.seq >= marker.keep_from_seq && m.seq < compaction!.seq).map((m) => `${m.role}: ${m.parts.map((p) => p.type === "text" ? p.text : p.type === "tool" ? `[${p.tool}: ${p.summary}]` : "").filter(Boolean).join(" ")}`).join("\n\n") : "";
        const seed = compacted && round === 0 ? `${marker.text}\n\n${kept}\n\n` : "";
        const message = round === 0 ? `${seed}${carriedNote ? `${carriedNote}\n\n` : ""}${guardPrompt(input.message)}` : closing ? CLOSING_MESSAGE : continueMessage(allowed);
        const window = await codingWindow().catch(() => null);
        const config = openCodeConfig({ gatewayUrl: gateway, key, tier: input.tier, allowEdit: granted.edit, allowBash: granted.bash, readOnly: row.mode === "plan", contextTokens: agentContextTokens(window), voice: voiceFor(row.personId), mode: row.mode });
        const feed = (line: string) => {
          if (!line.trim()) return;
          let parsed: unknown; try { parsed = JSON.parse(line); } catch { return; }
          const mapped = mapOpenCodeEvent(parsed);
          for (const ev of mapped.events) { if (ev.kind !== "project_note") lastKind = ev.kind; host.emit(ev); }
          if (mapped.tokens) { tokensIn += mapped.tokens.input; tokensOut += mapped.tokens.output; }
          if (mapped.blocked) blocked.push(mapped.blocked);
        };
        let exit: number | null = null; let stderrTail = "";
        if (deps.runRound) {
          ({ exit, stderrTail } = await deps.runRound({ sessionId: input.sessionId, message, continued, config, signal, onLine: feed, permit: (request) => host.permit(request) }));
          // It asked while it ran: a refusal there is the answer, not a reason for another round.
          blocked.length = 0;
        } else {
          const sandbox = deps.sandbox!;
          const argv = ["opencode", "run", "--format", "json", "--model", `maipai/${GATEWAY_MODEL}`, ...(continued ? ["--continue"] : []), message];
          const env = agentEnv({ OPENCODE_CONFIG_CONTENT: config, XDG_CONFIG_HOME: OPENCODE_CONFIG_HOME });
          // W2-A: the ask_person tool file goes into the sandbox's OpenCode config dir before the run. Best effort: a sandbox that cannot write it simply has no question tool.
          for await (const chunk of sandbox.exec({ sessionId: input.sessionId, argv: ["sh", "-c", ASK_PERSON_SETUP_SCRIPT], cwd: "/workspace", env, signal })) { void chunk; }
          let buffer = "";
          for await (const chunk of sandbox.exec({ sessionId: input.sessionId, argv, cwd: "/workspace", env, signal })) {
            if ("exit" in chunk) { exit = chunk.exit; continue; }
            if (chunk.stream !== "stdout") { stderrTail = (stderrTail + chunk.text).slice(-2000); continue; } // stderr can hold anything the tools print; it is only matched for a connection failure here, never stored or logged
            buffer += chunk.text;
            let at: number; while ((at = buffer.indexOf("\n")) >= 0) { feed(buffer.slice(0, at)); buffer = buffer.slice(at + 1); }
          }
          feed(buffer);
        }
        if (signal.aborted) return {};
        if (exit !== 0) throw new CodingTurnError(GATEWAY_DOWN.test(stderrTail) ? "gateway_unreachable" : modelTrouble(input.sessionId) ?? "agent_exit");
        // Per-action asks: each distinct permission the agent was refused is put to the brake with the action it wanted; an allow turns it on for the next round.
        let newlyGranted = false; allowed = [];
        for (const effect of ["file_write", "command"] as const) {
          const wanted = blocked.find((b) => b.effect === effect);
          const already = effect === "file_write" ? granted.edit : granted.bash;
          if (!wanted || already || row.mode === "plan") continue;
          if ((await host.permit({ effect, detail: wanted.detail })) === "allow") { if (effect === "file_write") granted.edit = true; else granted.bash = true; newlyGranted = true; allowed.push(wanted); }
          if (signal.aborted) return {};
        }
        if (newlyGranted) continue;
        if (closing || lastKind === null || ["text", "question", "review"].includes(lastKind)) break;
        closing = true;
      }
      return { usage: { input_tokens: tokensIn, output_tokens: tokensOut } };
    },
    async compact(input): Promise<string> {
      const row = sessionById(input.sessionId); if (!row) throw new Error("session_missing");
      const gateway = deps.gatewayUrl(input.sessionId); if (!gateway) throw new Error("gateway_missing");
      const key = await deps.sessionKey({ personId: row.personId, sessionId: row.id, tier: row.tier as Tier }); if (!key) throw new Error("no_session_key");
      const prompt = `Summarize the earlier part of this coding session so work can continue. Keep decisions, goals, completed steps, failures, and unresolved questions. Do not claim actions that did not happen. Return only the summary.\n\n${input.thread}`;
      const config = openCodeConfig({ gatewayUrl: gateway, key, tier: row.tier as Tier, allowEdit: false, allowBash: false, readOnly: true, contextTokens: agentContextTokens(await codingWindow()) });
      let output = "";
      const onLine = (line: string) => { try { const event = mapOpenCodeEvent(JSON.parse(line)); output += event.events.filter((e) => e.kind === "text").map((e) => e.text).join(""); } catch { /* unknown output is ignored */ } };
      const result = await deps.runRound?.({ sessionId: row.id, message: prompt, continued: false, config, signal: input.signal, onLine, permit: async () => "deny" });
      if (!deps.runRound || result?.exit !== 0 || !output.trim()) throw new Error("compaction_failed");
      return output.trim();
    },
  };
}

/** The brake, once per turn, for the permissions OpenCode's run mode takes: file edits and commands. Plan mode never writes (the brake says never); a denied ask turns the permission off. */
async function permissions(host: CodingHost, mode: string): Promise<{ edit: boolean; bash: boolean }> {
  if (mode === "plan") return { edit: false, bash: false };
  const edit = (await host.permit({ effect: "file_write" })) === "allow";
  const bash = (await host.permit({ effect: "command" })) === "allow";
  return { edit, bash };
}

import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { eq } from "drizzle-orm";
const sessionById = (id: string) => db.select().from(codingSessions).where(eq(codingSessions.id, id)).get();
