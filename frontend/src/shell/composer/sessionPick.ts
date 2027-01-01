import { codeAgentFixtures, type CodeAgentId, type ComposerChoice, type Effort } from "./composerPick";

const AGENT_OF_KIND: Record<string, CodeAgentId> = { local: "local", claude_code: "claude-code", codex: "codex", claude_api: "claude-api" };

/** The composer pick a live session stands for: its own worker, with the model and effort it runs on (the local coder's level is its tier).
 * Undefined for a session kind the picker does not list (the helper). */
export function choiceForSession(s: { agent_kind?: string | undefined; model?: string | null | undefined; effort?: string | null | undefined; tier?: string | null | undefined }): ComposerChoice | undefined {
  const agent = AGENT_OF_KIND[s.agent_kind ?? "local"];
  if (!agent) return undefined;
  const fixture = codeAgentFixtures().find((a) => a.id === agent);
  if (!fixture) return undefined;
  const model = agent === "local" ? (s.tier ?? fixture.defaultModel) : (s.model ?? fixture.defaultModel);
  return { kind: "code", agent, model, effort: (agent === "local" ? fixture.defaultEffort : (s.effort ?? fixture.defaultEffort)) as Effort };
}
