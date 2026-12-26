import { i18n } from "@lingui/core";
import type { ComposerPickerGroup, ComposerPickerItem } from "@maipai/ui/src/elements/composer-agent-picker";
import { WORKER_ICON } from "@/shell/composer/workerIcons";
import type { WorkerUsage } from "@/shell/composer/workerUsage";
import { codeAgentFixtures, mergeLiveAgents, PERMISSION_MODES, permissionWords, type CodeAgentFixture, type ComposerChoice, type Effort, type PermissionMode } from "@/shell/composer/composerPick";

export interface ChatChoice { id: "instant" | "thinking"; word: string; line: string }
export interface PickerHandlers { permission: PermissionMode; onPermission: (mode: PermissionMode) => void; onModel: (agent: CodeAgentFixture, model: string) => void; onEffort: (agent: CodeAgentFixture, effort: Effort) => void }

const EFFORT_WORDS: Record<Effort, string> = { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };


/** A usage figure says what it measures: "41% used" at the end of the row, "41% of the 5 hour limit used" for the tooltip. A worker with no meter (the local coder) says where it runs instead. All figures come from workerUsage(). */
function usageWords(agent: CodeAgentFixture, usage: WorkerUsage | undefined): Pick<ComposerPickerItem, "meta" | "metaHint" | "description"> {
  const first = usage?.windows?.[0];
  if (!first) return { description: agent.usage };
  return { meta: i18n._({ id: "{percent}% used", message: "{percent}% used", values: { percent: first.usedPct } }), metaHint: [first.words, first.resets].filter(Boolean).join(". ") };
}

/** The detail panel's meters, from the same windows as the row. A worker with no reported limit has none: never a stand-in figure. */
function detailMeters(agent: CodeAgentFixture, usage: WorkerUsage | undefined): CodeAgentFixture["meters"] {
  if (!usage?.windows) return [];
  return usage.windows.map((w) => ({ id: w.window, label: w.window === "5 hour" ? i18n._({ id: "5 hour limit", message: "5 hour limit" }) : i18n._({ id: "Weekly limit", message: "Weekly limit" }), value: [w.words, w.resets].filter(Boolean).join(". "), percent: w.usedPct }));
}

/** What the sheet shows around a worker: `locked` is a started session (the worker row alone, with one line saying so); `permissions` is false where the footer already holds the mode. */
export interface PickerShow { locked: boolean; permissions: boolean }
const SHOW_ALL: PickerShow = { locked: false, permissions: true };

function agentItem(agent: CodeAgentFixture, choice: ComposerChoice, handlers: PickerHandlers, usage: readonly WorkerUsage[], show: PickerShow = SHOW_ALL): ComposerPickerItem {
  if (!agent.ready) return { id: `code:${agent.id}`, name: agent.name, icon: WORKER_ICON[agent.id], actionLabel: i18n._({ id: "Set up", message: "Set up" }) };
  const on = choice.kind === "code" && choice.agent === agent.id;
  const model = on ? choice.model : agent.defaultModel;
  const effort = on ? choice.effort : agent.defaultEffort;
  const isLocal = agent.id === "local";
  return {
    id: `code:${agent.id}`, name: agent.name, icon: WORKER_ICON[agent.id], selected: on, ...(show.locked ? {} : usageWords(agent, usage.find((u) => u.id === agent.id))),
    detail: {
      // Locked: the row (name and lock) is the header, so the panel repeats no name and no note; an outside worker gets one short privacy line.
      title: show.locked ? "" : agent.name, ...(show.locked ? (isLocal ? {} : { note: i18n._({ id: "Only your messages leave this Home", message: "Only your messages leave this Home" }) }) : { note: agent.note }),
      sections: [
        { id: "model", label: isLocal ? i18n._({ id: "Level", message: "Level" }) : i18n._({ id: "Model", message: "Model" }), value: model, options: agent.models, onChange: (value) => handlers.onModel(agent, value) },
        ...(agent.efforts.length > 0 ? [{ id: "effort", label: i18n._({ id: "Effort", message: "Effort" }), style: "segmented" as const, value: effort, options: agent.efforts.map((level) => ({ value: level, label: EFFORT_WORDS[level] })), onChange: (value: string) => handlers.onEffort(agent, value as Effort) }] : []),
        // How much the agent asks first lives here, with the worker it applies to, so the composer row stays one quiet line.
        ...(show.permissions ? [{ id: "permission", label: i18n._({ id: "Permissions", message: "Permissions" }), value: handlers.permission, options: PERMISSION_MODES.map((mode) => ({ value: mode, label: permissionWords(mode) })), onChange: (value: string) => handlers.onPermission(value as PermissionMode) }] : []),
      ],
      ...(show.locked ? {} : { meters: detailMeters(agent, usage.find((u) => u.id === agent.id)) }),
    },
  };
}

/** The picker's groups: Auto; "On this Home" (the Answer style choices and the local coder); "Outside agents". Code rows only for coding-on people. */
export function buildPickerGroups(opts: { codingOn: boolean; agents?: readonly CodeAgentFixture[]; choice: ComposerChoice; chat: readonly ChatChoice[]; handlers: PickerHandlers; show?: PickerShow; usage?: readonly WorkerUsage[] }): ComposerPickerGroup[] {
  const { codingOn, choice, chat, handlers } = opts;
  const show = opts.show ?? SHOW_ALL;
  const agents = codingOn ? opts.agents ?? mergeLiveAgents(codeAgentFixtures(), {}) : [];
  const usage = codingOn ? opts.usage ?? [] : [];
  const local = agents.find((agent) => agent.id === "local");
  const outside = agents.filter((agent) => agent.id !== "local");
  // A started session cannot change worker: its one row, nothing to pick instead.
  if (show.locked && choice.kind === "code") {
    const own = agents.find((agent) => agent.id === choice.agent);
    if (own) return [{ id: "locked", items: [agentItem(own, choice, handlers, usage, show)] }];
  }
  const home: ComposerPickerItem[] = [
    ...chat.map((c) => ({ id: `chat:${c.id}`, name: c.word, icon: c.id === "thinking" ? "brain" : "zap", description: c.line, selected: choice.kind === "chat" && choice.id === c.id })),
    ...(local ? [agentItem(local, choice, handlers, usage, show)] : []),
  ];
  return [
    { id: "auto", items: [{ id: "auto", name: i18n._({ id: "Auto", message: "Auto" }), icon: "sparkles", description: i18n._({ id: "companion decides", message: "companion decides" }), selected: choice.kind === "auto" }] },
    ...(home.length > 0 ? [{ id: "home", label: i18n._({ id: "On this Home", message: "On this Home" }), items: home }] : []),
    ...(outside.length > 0 ? [{ id: "outside", label: i18n._({ id: "Outside agents", message: "Outside agents" }), items: outside.map((agent) => agentItem(agent, choice, handlers, usage)) }] : []),
  ];
}
