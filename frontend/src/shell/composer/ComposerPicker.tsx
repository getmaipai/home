import { i18n } from "@lingui/core";
import { useContext, useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { codeApi } from "@/apps/code/codeApi";
import { useChatWorkspace } from "@/shell/chatWorkspacePane";
import { ComposerAgentPicker } from "@maipai/ui/src/elements/composer-agent-picker";
import { ThinkingModeCapabilityContext, ThinkingModeContext, ChatAgeBandContext } from "@/apps/chat/chatThreadContexts";
import { MODE_CHOICES } from "@/apps/chat/composerModeLines";
import { buildPickerGroups } from "@/shell/composer/composerPickerGroups";
import { useLiveAgents, useWorkerUsage } from "@/shell/composer/useWorkerOptions";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { defaultChoiceForAgent, pickLabel, pickerLabelDetail, setPick, workerRoute, takeMenuRequest, type CodeAgentId, useComposerPick, useMenuRequest } from "@/shell/composer/composerPick";

// Built on the kit's ComposerAgentPicker: no Home look, only data, handlers and copy. Phase 1 data is fixture (composerPick.ts).

/** Where an agent with no account gets set up (Phase 1 fixture target; the Accounts page owns it later). */
export const AGENT_ACCOUNTS_PATH = "/settings/agent-accounts";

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
  const { setMode } = useContext(ThinkingModeContext);
  const capability = useContext(ThinkingModeCapabilityContext);
  const adult = useContext(ChatAgeBandContext) === "adult";
  const navigate = useNavigate();
  const { choice, permission } = useComposerPick();
  const [open, setOpen] = useRequestedOpen(1);
  const chat = !adult ? [] : MODE_CHOICES.filter((c) => (c.id === "instant" ? capability === "switchable" : capability !== "none")).map((c) => ({ id: c.id, word: c.word, line: c.line }));
  const chatWord = (id: "instant" | "thinking") => MODE_CHOICES.find((c) => c.id === id)?.word ?? id;
  const phone = useIsPhoneLayout();
  const { sessionId } = useChatWorkspace();
  // The Level control sits beside the mode once a session is open on a wider screen; a phone keeps the level in the sheet.
  // Below the input there is room for the worker, model and effort in full.
  const detail = pickerLabelDetail({ phone, levelControlVisible: Boolean(sessionId) && !belowInput });
  const fullLabel = pickLabel(choice, chatWord);
  const label = pickLabel(choice, chatWord, detail);
  const agents = useLiveAgents(codingOn);
  const usage = useWorkerUsage(codingOn);
  // With a coding session open, a model, effort or Level pick on its own worker reaches that session (the next message uses it); the pick is kept when the hub refuses.
  const queryClient = useQueryClient();
  const applyLive = (agent: { id: CodeAgentId }, change: { model?: string; effort?: string }) => {
    if (!sessionId || choice.kind !== "code" || choice.agent !== agent.id) return;
    const route = workerRoute(agent.id);
    const done = route ? codeApi.setWorkerChoice(route, sessionId, change) : change.model ? codeApi.setTier(sessionId, change.model as never) : undefined;
    void done?.then(() => Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] }), queryClient.invalidateQueries({ queryKey: ["code-tiers"] })]), () => undefined);
  };
  const accessible = i18n._({ id: "Who answers: {name}", message: "Who answers: {name}", values: { name: fullLabel } });
  return {
    label, truncate: !belowInput, ariaLabel: accessible, menuLabel: i18n._({ id: "Who answers", message: "Who answers" }), open, onOpenChange: setOpen, locked,
    // Wide rows, hung from the composer box; the locked sheet's one-line header already names the worker, so its detail title is left out.
    menuWidth: "wide" as const, anchor: "composer" as const, side: "below" as const, hideTitle: locked,
    ...(locked ? { lockedHint: i18n._({ id: "This session stays with {name}", message: "This session stays with {name}", values: { name: choice.kind === "code" ? (agents.find((a) => a.id === choice.agent)?.name ?? "") : "" } }) } : {}),
    groups: buildPickerGroups({
      codingOn, agents, usage, choice, chat,
      // The footer holds the mode (phone meta row, wide status footer) once a session is open, so the picker does not repeat it.
      show: { locked, permissions: !sessionId },
      handlers: {
        permission, onPermission: (mode) => setPick({ permission: mode }),
        onModel: (agent, model) => { applyLive(agent, { model }); setPick({ choice: { kind: "code", agent: agent.id, model, effort: choice.kind === "code" && choice.agent === agent.id ? choice.effort : agent.defaultEffort } }); },
        onEffort: (agent, effort) => { applyLive(agent, { effort }); setPick({ choice: { kind: "code", agent: agent.id, model: choice.kind === "code" && choice.agent === agent.id ? choice.model : agent.defaultModel, effort } }); },
      },
    }),
    onSelect: (id: string) => {
      if (id === "auto") { setPick({ choice: { kind: "auto" } }); return; }
      if (id.startsWith("chat:")) { const mode = id.slice(5) as "instant" | "thinking"; setMode(mode); setPick({ choice: { kind: "chat", id: mode } }); return; }
      const agent = agents.find((entry) => `code:${entry.id}` === id);
      if (agent && !(choice.kind === "code" && choice.agent === agent.id)) setPick({ choice: defaultChoiceForAgent(agent) });
    },
    onAction: () => { void navigate(AGENT_ACCOUNTS_PATH); },
  };
}

export { ComposerAgentPicker };
