import { i18n } from "@lingui/core";
import { useContext, useState, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { codeApi } from "@/apps/code/codeApi";
import { workerWords } from "@/apps/code/codeThreadParts";
import { workerIconOfKind } from "@/shell/composer/workerIcons";
import { useChatWorkspace } from "@/shell/chatWorkspacePane";
import { ComposerAgentPicker } from "@maipai/ui/src/elements/composer-agent-picker";
import { ThinkingModeCapabilityContext, ThinkingModeContext, ChatAgeBandContext } from "@/apps/chat/chatThreadContexts";
import { MODE_CHOICES } from "@/apps/chat/composerModeLines";
import { buildPickerGroups } from "@/shell/composer/composerPickerGroups";
import { useChatLevels, useLiveAgents, useRetryWorkerOptions, useWorkerUsage } from "@/shell/composer/useWorkerOptions";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { defaultChoiceForAgent, pickLabel, pickerLabelDetail, setPick, workerRoute, takeMenuRequest, providerName, DEFAULT_PICK, type CodeAgentFixture, type CodeAgentId, useComposerPick, useMenuRequest } from "@/shell/composer/composerPick";

// Built on the kit's ComposerAgentPicker: no Home look, only data, handlers and copy. Phase 1 data is fixture (composerPick.ts).

/** `/model` and `/mode` open the picker by asking through the pick store. */
function useRequestedOpen(requestId: 1) {
  const [open, setOpen] = useState(false);
  const request = useMenuRequest();
  useEffect(() => { if (request === requestId && takeMenuRequest() === requestId) setOpen(true); }, [request, requestId]);
  return [open, setOpen] as const;
}

/** Everyone gets the Chat choices (the Answer style); only coding-on people get the local coder and the outside agents.
 * `locked` (a started outside-agent session) fixes the worker; its model and effort stay changeable. */
export function useComposerPickerProps(codingOn: boolean, locked: boolean, belowInput = false) {
  const { mode: thinkingMode, setMode } = useContext(ThinkingModeContext);
  const thinking = thinkingMode === "thinking";
  const capability = useContext(ThinkingModeCapabilityContext);
  const adult = useContext(ChatAgeBandContext) === "adult";
  const pick = useComposerPick();
  const { choice, permission } = pick;
  const [open, setOpen] = useRequestedOpen(1);
  const chat = !adult ? [] : MODE_CHOICES.filter((c) => (c.id === "instant" ? capability === "switchable" : capability !== "none")).map((c) => ({ id: c.id, word: c.word, line: c.line }));
  const chatWord = (id: "instant" | "thinking") => MODE_CHOICES.find((c) => c.id === id)?.word ?? id;
  const phone = useIsPhoneLayout();
  const { sessionId } = useChatWorkspace();
  // The Level control sits beside the mode once a session is open on a wider screen; a phone keeps the level in the sheet.
  // Below the input there is room for the worker, model and effort in full.
  const detail = pickerLabelDetail({ phone, levelControlVisible: Boolean(sessionId) && !belowInput });
  const local = codingOn ? { thinking: thinking && capability !== "none" } : undefined;
  const agents = useLiveAgents(codingOn, sessionId);
  const offeredLevels = useChatLevels(!codingOn && adult);
  const chatLevel = !codingOn && adult ? pick.level : undefined;
  const retry = useRetryWorkerOptions();
  const fullLabel = pickLabel(choice, chatWord, "full", local, codingOn ? agents : undefined);
  const styleLabel = pickLabel(choice, chatWord, detail, local, codingOn ? agents : undefined);
  const label = chatLevel ? `${chatLevel === "max" ? i18n._({ id: "Max", message: "Max" }) : i18n._({ id: "Boost", message: "Boost" })} \u00b7 ${i18n._({ id: "Thinking", message: "Thinking" })}` : styleLabel;
  const usage = useWorkerUsage(codingOn);
  // With a coding session open, a model, effort or Level pick on its own worker reaches that session (the next message uses it); the pick is kept when the hub refuses.
  const queryClient = useQueryClient();
  const applyLive = (agent: { id: CodeAgentId }, change: { model?: string; effort?: string }) => {
    if (!sessionId || choice.kind !== "code" || choice.agent !== agent.id) return;
    const route = workerRoute(agent.id);
    const done = route ? codeApi.setWorkerChoice(route, sessionId, change) : change.model ? codeApi.setTier(sessionId, change.model as never) : undefined;
    void done?.then(() => Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] }), queryClient.invalidateQueries({ queryKey: ["code-tiers"] })]), () => undefined);
  };
  const pickModel = (agent: CodeAgentFixture, model: string) => { applyLive(agent, { model }); setPick({ choice: { kind: "code", agent: agent.id, model, effort: choice.kind === "code" && choice.agent === agent.id ? choice.effort : agent.defaultEffort } }); };
  // A remembered provider that is no longer set up gives way to Local, unless a session already runs on it.
  const gone = choice.kind === "code" && !locked && !sessionId && agents.some((agent) => agent.id === choice.agent && !agent.ready);
  useEffect(() => { if (gone) setPick({ choice: DEFAULT_PICK.choice }); }, [gone]);
  const accessible = i18n._({ id: "Who answers: {name}", message: "Who answers: {name}", values: { name: fullLabel } });
  // A helper session is no worker the picker lists, so the control names it as the sidebar and thread do and offers no choice.
  const session = useQuery({ queryKey: ["code-session", sessionId], queryFn: () => codeApi.view(sessionId!), enabled: codingOn && Boolean(sessionId), retry: false, refetchInterval: false }).data?.session;
  const helper = session?.agent_kind === "claude_helper" ? workerWords(session.agent_kind) : undefined;
  const picker = {
    label, truncate: !belowInput, ariaLabel: accessible, menuLabel: i18n._({ id: "Who answers", message: "Who answers" }), open, onOpenChange: setOpen, locked,
    // Wide rows, hung from the composer box; the locked sheet's one-line header already names the worker, so its detail title is left out.
    menuWidth: "wide" as const, anchor: "composer" as const, side: "below" as const, hideTitle: locked,
    ...(locked ? { lockedHint: i18n._({ id: "This session stays with {name}", message: "This session stays with {name}", values: { name: choice.kind === "code" ? providerName(choice.agent) : "" } }) } : {}),
    groups: buildPickerGroups({
      codingOn, agents, usage, choice, chat, levels: offeredLevels, level: chatLevel,
      show: { locked },
      handlers: {
        permission, onPermission: (mode) => setPick({ permission: mode }),
        thinking, onThinking: adult && capability === "switchable" ? (on: boolean) => setMode(on ? "thinking" : "instant") : undefined,
        onModel: pickModel,
        onRetry: retry,
        onEffort: (agent, effort) => { applyLive(agent, { effort }); setPick({ choice: { kind: "code", agent: agent.id, model: choice.kind === "code" && choice.agent === agent.id ? choice.model : agent.defaultModel, effort } }); },
      },
    }),
    onSelect: (id: string) => {
      if (id === "auto") { setPick({ choice: { kind: "auto" } }); return; }
      if (id.startsWith("chat:")) { const mode = id.slice(5) as "instant" | "thinking"; setMode(mode); setPick({ choice: { kind: "chat", id: mode } }); return; }
      if (id.startsWith("level:") && !codingOn) {
        const level = id.slice(6);
        setPick({ level: level === "boost" || level === "max" ? level : undefined });
        return;
      }
      if (id.startsWith("level:")) {
        const own = agents.find((entry) => entry.id === "local");
        if (own) pickModel(own, id.slice(6));
        return;
      }
      const agent = agents.find((entry) => `code:${entry.id}` === id);
      if (agent && !(choice.kind === "code" && choice.agent === agent.id)) setPick({ choice: defaultChoiceForAgent(agent) });
    },
  };
  if (!helper) return picker;
  return { ...picker, label: helper, ariaLabel: i18n._({ id: "Who answers: {name}", message: "Who answers: {name}", values: { name: helper } }), locked: true, hideTitle: true,
    lockedHint: i18n._({ id: "This session stays with {name}", message: "This session stays with {name}", values: { name: helper } }),
    groups: [{ id: "locked", items: [{ id: "helper", name: helper, icon: workerIconOfKind("claude_helper"), selected: true }] }], onSelect: () => {} };
}

export { ComposerAgentPicker };
