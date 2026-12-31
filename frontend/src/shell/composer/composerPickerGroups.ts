import { i18n } from "@lingui/core";
import type { ComposerPickerGroup, ComposerPickerItem, ComposerPickerRow } from "@maipai/ui/src/elements/composer-agent-picker";
import { WORKER_ICON } from "@/shell/composer/workerIcons";
import { outWords, windowLines, type WorkerUsage } from "@/shell/composer/workerUsage";
import { codeAgentFixtures, effortWord, mergeLiveAgents, providerName, type CodeAgentFixture, type CodeAgentId, type ComposerChoice, type Effort, type PermissionMode } from "@/shell/composer/composerPick";

export interface ChatChoice { id: "instant" | "thinking"; word: string; line: string }
export interface PickerHandlers { permission: PermissionMode; onPermission: (mode: PermissionMode) => void; onModel: (agent: CodeAgentFixture, model: string) => void; onEffort: (agent: CodeAgentFixture, effort: Effort) => void; thinking?: boolean; onThinking?: ((on: boolean) => void) | undefined; onRetry?: (agent: CodeAgentId) => void }

/** How many of a program's models a submenu lists before "More models". */
const MODELS_SHOWN = 4;

/** A usage figure says what it measures: "41% used" at the end of the row, "41% of the 5 hour limit used" for the tooltip. All figures come from workerUsage(). */
function usageWords(usage: WorkerUsage | undefined): Pick<ComposerPickerItem, "meta" | "metaHint"> {
  const first = usage?.windows?.[0];
  if (!first) return {};
  return { meta: i18n._({ id: "{percent}% used", message: "{percent}% used", values: { percent: first.usedPct } }), metaHint: [first.words, first.resets].filter(Boolean).join(". ") };
}

/** What the menu shows around a worker: `locked` is a started session (that provider's row alone). */
export interface PickerShow { locked: boolean }

/** The provider row and its side menu: the program's models, then Effort; the local coder's levels, then Thinking. */
function providerItem(agent: CodeAgentFixture, choice: ComposerChoice, handlers: PickerHandlers, usage: readonly WorkerUsage[]): ComposerPickerItem {
  const id = `code:${agent.id}`;
  const name = providerName(agent.id);
  const icon = WORKER_ICON[agent.id];
  const local = agent.id === "local";
  // Auto and the old Instant and Thinking picks are the local coder at its default level.
  const on = choice.kind === "code" ? choice.agent === agent.id : local;
  const model = choice.kind === "code" && on ? choice.model : agent.defaultModel;
  const effort = choice.kind === "code" && on ? choice.effort : agent.defaultEffort;
  const own = local ? undefined : usage.find((u) => u.id === agent.id);
  const out = own?.out;
  const held = out ? { disabled: true } : {};
  const modelRow = (option: CodeAgentFixture["models"][number]): ComposerPickerRow => ({ id: option.value, label: option.label, selected: on && option.value === model, ...held, onSelect: () => handlers.onModel(agent, option.value) });
  // Set up, but its lists did not come back: the reason and a way to ask again, never a missing row.
  if (!local && agent.confirmed && !agent.ready) {
    const retry = () => handlers.onRetry?.(agent.id);
    return { id, name, icon, selected: on, submenu: { rows: [{ id: "note", label: agent.note ?? "", onSelect: retry }, { id: "retry", label: i18n._({ id: "Retry", message: "Retry" }), onSelect: retry }] } };
  }
  const rows: ComposerPickerRow[] = (local ? agent.models : agent.models.slice(0, MODELS_SHOWN)).map(modelRow);
  if (local && on && (model === "boost" || model === "max")) {
    // PREP-52: a level is a thinking level, so Thinking is On and there is nothing to switch.
    rows.push({ id: "thinking-locked", label: i18n._({ id: "Thinking", message: "Thinking" }), detail: i18n._({ id: "On", message: "On" }), selected: true });
  } else if (local && handlers.onThinking) {
    const set = handlers.onThinking;
    const thinking = Boolean(handlers.thinking);
    const word = (value: boolean) => (value ? i18n._({ id: "On", message: "On" }) : i18n._({ id: "Off", message: "Off" }));
    rows.push({ id: "thinking", label: i18n._({ id: "Thinking", message: "Thinking" }), value: word(thinking), rows: [true, false].map((value) => ({ id: value ? "on" : "off", label: word(value), selected: thinking === value, onSelect: () => set(value) })) });
  }
  if (!local && agent.efforts.length > 0) {
    rows.push({ id: "effort", ...held, label: i18n._({ id: "Effort", message: "Effort" }), value: effortWord(effort), rows: agent.efforts.map((level) => ({ id: level, label: effortWord(level), selected: level === effort, onSelect: () => handlers.onEffort(agent, level) })) });
  }
  if (!local && agent.models.length > MODELS_SHOWN) rows.push({ id: "more", ...held, label: i18n._({ id: "More models", message: "More models" }), rows: agent.models.slice(MODELS_SHOWN).map(modelRow) });
  return { id, name, icon, selected: on, ...(out ? { description: outWords(out) } : usageWords(own)), submenu: { rows, ...(own ? { notes: windowLines(own) } : {}) } };
}

/** With no provider set up the menu opens straight to Local's choices. */
function localItems(agent: CodeAgentFixture, choice: ComposerChoice, handlers: PickerHandlers): ComposerPickerItem[] {
  return (providerItem(agent, choice, handlers, []).submenu?.rows ?? []).map((row) => row.rows
    ? { id: row.id, name: row.label, ...(row.value ? { meta: row.value } : {}), submenu: { rows: row.rows } }
    : row.id === "thinking-locked"
    ? { id: row.id, name: row.label, ...(row.detail ? { meta: row.detail } : {}) }
    : { id: `level:${row.id}`, name: row.label, selected: Boolean(row.selected) });
}

/** The menu, provider first: Local, then what leaves the home. Coding off keeps the Answer style choices only. */
export function buildPickerGroups(opts: { codingOn: boolean; agents?: readonly CodeAgentFixture[]; choice: ComposerChoice; chat: readonly ChatChoice[]; handlers: PickerHandlers; show?: PickerShow; usage?: readonly WorkerUsage[]; levels?: readonly string[]; level?: string | undefined }): ComposerPickerGroup[] {
  const { codingOn, choice, chat, handlers } = opts;
  if (!codingOn) {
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
  const agents = opts.agents ?? mergeLiveAgents(codeAgentFixtures(), {});
  const usage = opts.usage ?? [];
  // A started session cannot change provider: its one row, nothing to pick instead.
  if (opts.show?.locked && choice.kind === "code") {
    const own = agents.find((agent) => agent.id === choice.agent);
    // With no other provider set up, a local session opens straight to its levels, the same as a new chat.
    const alone = own?.id === "local" && !agents.some((agent) => agent.id !== "local" && agent.confirmed);
    if (own) return [{ id: "locked", items: alone ? localItems(own, choice, handlers) : [providerItem(own, choice, handlers, usage)] }];
  }
  const local = agents.find((agent) => agent.id === "local");
  // A provider outside the home is offered only when it is set up for this person; setting one up lives in Settings.
  const outside = agents.filter((agent) => agent.id !== "local" && agent.confirmed).map((agent) => providerItem(agent, choice, handlers, usage));
  if (outside.length === 0) return local ? [{ id: "home", items: localItems(local, choice, handlers) }] : [];
  return [
    ...(local ? [{ id: "home", items: [providerItem(local, choice, handlers, usage)] }] : []),
    { id: "outside", label: i18n._({ id: "Leaves your home", message: "Leaves your home" }), items: outside },
  ];
}
