import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { modelTrouble } from "@/lib/codingModelTrouble";
import { CodingTurnError, type CodingAgent, type CodingTurnResult } from "@/lib/codingTurns";
import type { AgentEvent, CodingHost } from "@/lib/codingBridge";
import type { ExecSandbox } from "@/lib/codingSandbox";
import { listCodingMessages } from "@/lib/codingTranscript";
import { codingWindow } from "@/lib/codingContext";
import { codingInstructions } from "@/lib/codingInstructions";
import { codingVoiceFor } from "@/lib/codingVoice";
import { agentContextTokens, agentEnv, AGENT_CONTEXT_TOKENS, AGENT_MAX_OUTPUT_TOKENS, guardPrompt } from "@/lib/codingAgentDefaults";
import { noteForNewSession } from "@/lib/codingProjectNotes";
import { projectKeyOf } from "@/lib/codingProjectKey";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { eq } from "drizzle-orm";
import type { Tier } from "@/lib/tiers";

export const MAX_ARG_CHARS = 100_000;
export const MAX_APPROVAL_ASKS = 30;
export const SANDBOX_PROMPT = codingInstructions();
export interface CodingPiDeps {
  sandbox?: ExecSandbox;
  gatewayUrl: (sessionId?: string) => string | null;
  canMintKeys: () => boolean;
  sessionKey: (input: { personId: string; sessionId: string; tier: Tier }) => Promise<string | null>;
}
type Manifest = { pi: string; defaults: string[]; features: Record<string, { tools: string[]; extension?: string }>; baseTools: string[]; guards: string; approval: string };
const require = createRequire(import.meta.url);
const manifestPath = join(dirname(require.resolve("@maipai/code-agent/package.json")), "manifest.json");
export const CODE_AGENT_MANIFEST = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;

type Blocked = { tool: "bash" | "write" | "edit"; key: string; effect: "command" | "file_write"; detail: { command?: string; path?: string } };
const resultText = (result: any): string => Array.isArray(result?.content) ? result.content.filter((p: any) => p?.type === "text").map((p: any) => String(p.text ?? "")).join("\n") : "";
function parseBlocked(raw: string): Blocked | undefined {
  const marker = raw.match(/MAIPAI_NEEDS_APPROVAL\s+(\{[^\n]*\})/);
  if (!marker) return;
  try {
    const value = JSON.parse(marker[1]!);
    if (value.tool === "bash" && typeof value.command === "string") return { tool: "bash", key: value.command, effect: "command", detail: { command: value.command } };
    if ((value.tool === "write" || value.tool === "edit") && typeof value.path === "string") return { tool: value.tool, key: value.path, effect: "file_write", detail: { path: value.path } };
  } catch { /* malformed extension output is not an approval */ }
}
export function mapPiEvent(raw: any): { events: AgentEvent[]; tokens?: { input: number; output: number }; blocked?: Blocked } {
  if (!raw || typeof raw !== "object") return { events: [] };
  if (raw.type === "message_update") {
    const update = raw.assistantMessageEvent;
    if (update?.type === "text_delta" && typeof update.delta === "string") return { events: [{ kind: "text", text: update.delta }], ...(raw.usage ? { tokens: { input: Number(raw.usage.input) || 0, output: Number(raw.usage.output) || 0 } } : {}) };
    if (raw.usage) return { events: [], tokens: { input: Number(raw.usage.input) || 0, output: Number(raw.usage.output) || 0 } };
  }
  if (raw.type === "message_end" && raw.message?.role === "assistant" && raw.message.usage) return { events: [], tokens: { input: Number(raw.message.usage.input) || 0, output: Number(raw.message.usage.output) || 0 } };
  if (raw.type !== "tool_execution_end") return { events: [] };
  const name = String(raw.toolName ?? ""); const args = raw.args ?? {}; const result = raw.result ?? {}; const output = resultText(result);
  if (raw.isError) {
    const blocked = parseBlocked(output);
    if (blocked) return { events: [], blocked };
  }
  if (["bash", "write", "edit"].includes(name)) {
    if (name === "bash") {
      const exit = Number.isFinite(result.details?.exitCode) ? Number(result.details.exitCode) : raw.isError ? 1 : 0;
      return { events: [{ kind: "command", command: String(args.command ?? ""), exit_code: exit, duration_ms: Number(raw.durationMs) || 0, ...(output ? { output } : {}) }] };
    }
    return { events: [{ kind: "file_write", path: String(args.path ?? "") }] };
  }
  if (name === "todo") {
    const todos = Array.isArray(result.details?.todos) ? result.details.todos : [];
    return { events: [{ kind: "plan", items: todos.map((item: any) => ({ text: String(item.text ?? ""), done: item.done === true })) }] };
  }
  if (name === "grep" || name === "ls") {
    const pattern = name === "grep" ? String(args.pattern ?? "") : String(args.path ?? args.cwd ?? ".");
    const matches = output.split("\n").filter((line) => line.trim()).length;
    return { events: [{ kind: "search", pattern, matches }] };
  }
  return { events: [] };
}

export function piTools(mode: string): string[] {
  const features = mode === "plan" ? ["plan", "todo"] : CODE_AGENT_MANIFEST.defaults;
  return [...new Set([...CODE_AGENT_MANIFEST.baseTools.filter((tool) => mode !== "plan" || tool === "read"), ...features.flatMap((key) => CODE_AGENT_MANIFEST.features[key]?.tools ?? [])])];
}
const agentDir = "/opt/maipai-code";
const sessionDir = (id: string): string => `/tmp/maipai-pi-sessions/${id}`;
const MODELS_SCRIPT = [
  "node -e 'const fs=require(\"node:fs\");const p=process.env.PI_CODING_AGENT_DIR+\"/models.json\";const m={providers:{maipai:{baseUrl:process.env.MAIPAI_GATEWAY_URL,apiKey:\"$MAIPAI_KEY\",api:\"openai-completions\",headers:{\"x-maipai-coding-tier\":\"$MAIPAI_CODING_TIER\"},models:[{id:\"coding\",name:\"Coding\",contextWindow:Number(process.env.MAIPAI_CONTEXT_TOKENS),maxTokens:Number(process.env.MAIPAI_MAX_OUTPUT_TOKENS)}]}}};fs.mkdirSync(process.env.PI_CODING_AGENT_DIR,{recursive:true});fs.writeFileSync(p,JSON.stringify(m));'",
  "exec pi --mode json --no-extensions --no-skills --no-prompt-templates --no-themes --no-mcp --no-context-files -e /opt/maipai-code/extensions/guards.mjs -e /opt/maipai-code/extensions/approval.mjs ${TODO_EXTENSION} --session-dir \"$PI_SESSION_DIR\" ${PI_CONTINUE} --provider maipai --model coding --tools \"$PI_TOOLS\" \"$1\"",
].join("\n").replace("${TODO_EXTENSION}", "${PI_TODO_EXTENSION}").replace("${PI_CONTINUE}", "${PI_CONTINUE}");
export function piCommand(message: string, continued: boolean, tools: string[]): string[] {
  void continued; void tools;
  const script = MODELS_SCRIPT;
  return ["sh", "-c", script, "maipai", message];
}
const rowById = (id: string) => db.select().from(codingSessions).where(eq(codingSessions.id, id)).get();
const voiceFor = (personId: string): string | null => { const person = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined; return person ? codingVoiceFor(person) : null; };

export function createPiAgent(deps: CodingPiDeps): CodingAgent {
  return {
    ready: () => !deps.gatewayUrl() ? "Code sessions are not set up on this home yet: the coding gateway address for sandboxes is missing. Ask an admin to finish the Coding setup in Settings." : !deps.canMintKeys() ? "Code sessions cannot sign in to the coding gateway yet. Try again after the next update." : null,
    async runTurn(input): Promise<CodingTurnResult> {
      const row = rowById(input.sessionId); if (!row) throw new Error("session_missing");
      const gateway = deps.gatewayUrl(row.id); if (!gateway) throw new Error("gateway_missing");
      if (input.message.length > MAX_ARG_CHARS) throw new Error("message_too_long");
      const key = await deps.sessionKey({ personId: row.personId, sessionId: row.id, tier: input.tier }); if (!key) throw new Error("no_session_key");
      const hasPrior = listCodingMessages(row.personId, row.id).filter((m) => m.role === "user").length > 1;
      const projectKey = projectKeyOf(row.repo as { kind?: string; path?: string | null; url?: string | null } | null | undefined);
      const carry = !hasPrior && projectKey ? noteForNewSession(row.personId, projectKey) : null;
      const maxContext = agentContextTokens(await codingWindow().catch(() => null));
      const allowWrites = row.mode === "auto_edit" && await input.host.permit({ effect: "file_write" }) === "allow";
      const allowCommands = row.mode === "auto_edit" && await input.host.permit({ effect: "command" }) === "allow";
      if (input.signal.aborted) return {};
      let grants: { tool: string; key: string }[] = []; let asks = 0; let continued = hasPrior; let message = guardPrompt(carry ? `${carry}\n\n${input.message}` : input.message);
      let inputTokens = 0; let outputTokens = 0; let lastKind: string | null = null; let close = false;
      for (let pass = 0; pass <= MAX_APPROVAL_ASKS + 1; pass++) {
        const tools = piTools(row.mode);
        const approval = JSON.stringify({ mode: row.mode, allowWrites, allowCommands, grants });
        const env = agentEnv({ PI_CODING_AGENT_DIR: agentDir, PI_SESSION_DIR: sessionDir(row.id), PI_TOOLS: tools.join(","), PI_CONTINUE: continued ? "--continue" : "", PI_TODO_EXTENSION: tools.includes("todo") ? "-e /opt/maipai-code/extensions/todo.mjs" : "", MAIPAI_GATEWAY_URL: gateway, MAIPAI_KEY: key, MAIPAI_CODING_TIER: input.tier, MAIPAI_CONTEXT_TOKENS: String(maxContext), MAIPAI_MAX_OUTPUT_TOKENS: String(AGENT_MAX_OUTPUT_TOKENS), MAIPAI_APPROVAL: approval, MAIPAI_GUARD_ALLOW_COMMIT: "1", PI_OFFLINE: "1", PI_TELEMETRY: "0", PI_SKIP_VERSION_CHECK: "1" });
        const argv = ["sh", "-c", MODELS_SCRIPT, "maipai", message];
        let exit: number | null = null; let stderr = ""; let blocked: Blocked | undefined; let buffer = "";
        for await (const chunk of deps.sandbox!.exec({ sessionId: row.id, argv, cwd: "/workspace", env, signal: input.signal })) {
          if ("exit" in chunk) { exit = chunk.exit; continue; }
          if (chunk.stream !== "stdout") { stderr = (stderr + chunk.text).slice(-2000); continue; }
          buffer += chunk.text; let at: number;
          while ((at = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, at).replace(/\r$/, ""); buffer = buffer.slice(at + 1); if (!line.trim()) continue; let raw: unknown; try { raw = JSON.parse(line); } catch { continue; }
            const mapped = mapPiEvent(raw); for (const event of mapped.events) { lastKind = event.kind; input.host.emit(event); } if (mapped.tokens) { inputTokens = mapped.tokens.input; outputTokens = mapped.tokens.output; } blocked ??= mapped.blocked;
          }
        }
        if (buffer.trim()) { try { const mapped = mapPiEvent(JSON.parse(buffer)); for (const event of mapped.events) { lastKind = event.kind; input.host.emit(event); } if (mapped.tokens) { inputTokens = mapped.tokens.input; outputTokens = mapped.tokens.output; } blocked ??= mapped.blocked; } catch { /* incomplete final JSON record */ } }
        if (input.signal.aborted) return {};
        if (blocked && row.mode !== "plan") {
          if (++asks > MAX_APPROVAL_ASKS) throw new CodingTurnError("agent_exit");
          const answer = await input.host.permit({ effect: blocked.effect, detail: blocked.detail });
          if (answer !== "allow") break;
          grants.push({ tool: blocked.tool, key: blocked.key }); continued = true;
          message = `The exact action you requested is now permitted once. Continue the task and do that action: ${blocked.effect === "command" ? `run ${blocked.key}` : `write ${blocked.key}`}.`;
          continue;
        }
        if (exit !== 0) throw new CodingTurnError(/ECONNREFUSED|fetch failed|ETIMEDOUT|EHOSTUNREACH/.test(stderr) ? "gateway_unreachable" : modelTrouble(row.id) ?? "agent_exit");
        if (!close && lastKind && !["text", "question", "review"].includes(lastKind)) { close = true; continued = true; message = "Tell me briefly what happened and what remains. Do not run anything."; continue; }
        break;
      }
      return { usage: { input_tokens: inputTokens, output_tokens: outputTokens } };
    },
  };
}
