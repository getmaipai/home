import { i18n } from "@lingui/core";
import type { ComposerPanelMeter, ComposerPanelProvider, ComposerPanelRow, ComposerPanelSegments, ComposerPickerGroup, ComposerPickerPanel } from "@maipai/ui/src/elements/composer-agent-picker";
import { outWords, windowMeters, type WorkerUsage } from "@/shell/composer/workerUsage";
import { codeAgentFixtures, effortWord, mergeLiveAgents, providerName, type CodeAgentFixture, type CodeAgentId, type ComposerChoice, type Effort, type PermissionMode } from "@/shell/composer/composerPick";

export interface ChatChoice { id: "instant" | "thinking"; word: string; line: string }
export interface PickerHandlers { permission: PermissionMode; onPermission: (mode: PermissionMode) => void; onModel: (agent: CodeAgentFixture, model: string) => void; onEffort: (agent: CodeAgentFixture, effort: Effort) => void; thinking?: boolean; onThinking?: ((on: boolean) => void) | undefined; onRetry?: (agent: CodeAgentId) => void; onProvider?: (agent: CodeAgentFixture) => void }

/** How many of a program's models the panel lists before "More models". */
const MODELS_SHOWN = 4;

/** What the menu shows around a worker: `locked` is a started session (that provider alone). */
export interface PickerShow { locked: boolean }

const on = () => i18n._({ id: "On", message: "On" });
const off = () => i18n._({ id: "Off", message: "Off" });

function meters(usage: WorkerUsage): ComposerPanelMeter[] {
  return windowMeters(usage).map((m) => m.used === null
    ? { id: m.id, label: m.label, value: i18n._({ id: "Not reported", message: "Not reported" }) }
    : { id: m.id, label: m.label, percent: m.used, tone: m.state === "capped" ? "destructive" as const : m.state === "near" ? "warning" as const : "default" as const,
      value: [i18n._({ id: "{percent}% used.", message: "{percent}% used.", values: { percent: m.used } }), m.resets || i18n._({ id: "Reset time not reported", message: "Reset time not reported" })].join(" ") });
}

/** What a provider is to the household, the line under its name in the provider list. */
function providerLine(agent: CodeAgentId): string {
  if (agent === "local") return i18n._({ id: "Stays in your home", message: "Stays in your home" });
  return agent === "claude-api" ? i18n._({ id: "Pay per use", message: "Pay per use" }) : i18n._({ id: "Subscription", message: "Subscription" });
}

/** One provider's side of the panel: its models, then the local coder's Thinking or a program's Effort, then its limits. */
function panelProvider(agent: CodeAgentFixture, choice: ComposerChoice, handlers: PickerHandlers, usage: readonly WorkerUsage[]): ComposerPanelProvider {
  const local = agent.id === "local";
  // Auto and the old Instant and Thinking picks are the local coder at its default level.
  const current = choice.kind === "code" ? choice.agent === agent.id : local;
  const model = choice.kind === "code" && current ? choice.model : agent.defaultModel;
  const effort = choice.kind === "code" && current ? choice.effort : agent.defaultEffort;
  const own = local ? undefined : usage.find((u) => u.id === agent.id);
  const out = own?.out;
  const base = { id: agent.id, name: providerName(agent.id), line: out ? outWords(out) : providerLine(agent.id), caption: local ? providerLine("local") : i18n._({ id: "Leaves your home", message: "Leaves your home" }) };
  // Set up, but its lists did not come back: the reason and a way to ask again, never a missing provider.
  if (!local && agent.confirmed && !agent.ready) {
    return { ...base, models: [], notice: { text: agent.note ?? "", action: { label: i18n._({ id: "Retry", message: "Retry" }), onSelect: () => handlers.onRetry?.(agent.id) } } };
  }
  const row = (option: CodeAgentFixture["models"][number]): ComposerPanelRow => ({ id: option.value, label: option.label, selected: current && option.value === model, ...(out ? { disabled: true } : {}), onSelect: () => handlers.onModel(agent, option.value) });
  // The picked model is always on the first list, wherever the program put it.
  const listed = local ? agent.models : agent.models.filter((option, index) => index < MODELS_SHOWN || (current && option.value === model));
  const segments: ComposerPanelSegments[] = [];
  const thinking = (value: string, change: (value: string) => void, disabled = false): ComposerPanelSegments => ({ id: "thinking", label: i18n._({ id: "Thinking", message: "Thinking" }), value, disabled, onChange: change, options: [{ value: "off", label: off() }, { value: "on", label: on() }] });
  if (local && current && (model === "boost" || model === "max")) {
    // PREP-52: a level is a thinking level, so Thinking is On and there is nothing to switch.
    segments.push(thinking("on", () => undefined, true));
  } else if (local && handlers.onThinking) {
    const set = handlers.onThinking;
    segments.push(thinking(handlers.thinking ? "on" : "off", (value) => set(value === "on")));
  }
  if (!local && agent.efforts.length > 0) {
    segments.push({ id: "effort", label: i18n._({ id: "Effort", message: "Effort" }), value: effort, disabled: Boolean(out), options: agent.efforts.map((level) => ({ value: level, label: effortWord(level) })), onChange: (value) => handlers.onEffort(agent, value as Effort) });
  }
  return {
    ...base,
    models: listed.map(row),
    more: local ? [] : agent.models.filter((option) => !listed.includes(option)).map(row),
    segments,
    ...(out ? { notice: { text: outWords(out) } } : {}),
    ...(own?.ready ? { meters: meters(own) } : {}),
  };
}

/** PREP-56: the menu for a person with coding on, one panel: the provider, its models, its setting and its limits.
 * A provider outside the home is listed only when it is set up for this person; setting one up lives in Settings. */
export function buildPickerPanel(opts: { agents?: readonly CodeAgentFixture[]; choice: ComposerChoice; handlers: PickerHandlers; show?: PickerShow; usage?: readonly WorkerUsage[] }): ComposerPickerPanel {
  const { choice, handlers } = opts;
  const agents = opts.agents ?? mergeLiveAgents(codeAgentFixtures(), {});
  const usage = opts.usage ?? [];
  const picked = choice.kind === "code" ? choice.agent : "local";
  // A started session cannot change provider: its one entry, nothing to pick instead.
  const offered = agents.filter((agent) => (opts.show?.locked ? agent.id === picked : agent.id === "local" || agent.confirmed));
  return {
    current: picked,
    providers: offered.map((agent) => panelProvider(agent, choice, handlers, usage)),
    onProvider: (id) => {
      const agent = offered.find((entry) => entry.id === id);
      // A provider that cannot answer is shown, and the pick stays where it is (PREP-49).
      if (!agent || id === picked || !agent.ready || usage.find((u) => u.id === id)?.out) return;
      handlers.onProvider?.(agent);
    },
  };
}

/** The Answer style menu of a person with coding off. */
export function buildPickerGroups(opts: { choice: ComposerChoice; chat: readonly ChatChoice[]; levels?: readonly string[]; level?: string | undefined }): ComposerPickerGroup[] {
  const { choice, chat } = opts;
  const levels = opts.levels ?? [];
  const picked = opts.level ?? "standard";
  const fixtures = codeAgentFixtures()[0]!.models;
  // A level is a thinking level: with one picked, Instant is not on offer.
  const styles = picked === "standard" ? chat : chat.filter((c) => c.id === "thinking");
  return [
    { id: "auto", items: [{ id: "auto", name: i18n._({ id: "Auto", message: "Auto" }), icon: "sparkles", description: i18n._({ id: "companion decides", message: "companion decides" }), selected: choice.kind === "auto" }] },
    ...(styles.length > 0 ? [{ id: "home", label: i18n._({ id: "On this Home", message: "On this Home" }), items: styles.map((c) => ({ id: `chat:${c.id}`, name: c.word, icon: c.id === "thinking" ? "brain" : "zap", description: c.line, selected: picked === "standard" ? choice.kind === "chat" && choice.id === c.id : true })) }] : []),
    ...(levels.length > 1 ? [{ id: "level", label: i18n._({ id: "Level", message: "Level" }), items: levels.map((id) => ({ id: `level:${id}`, name: fixtures.find((m) => m.value === id)?.label ?? id, selected: id === picked })) }] : []),
  ];
}
