import { i18n } from "@lingui/core";
import { useContext, useState, useEffect } from "react";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { codeApi } from "@/apps/code/codeApi";
import { useChatWorkspace } from "@/shell/chatWorkspacePane";
import { ComposerAgentPicker } from "@maipai/ui/src/elements/composer-agent-picker";
import { ThinkingModeCapabilityContext, ThinkingModeContext, ChatAgeBandContext } from "@/apps/chat/chatThreadContexts";
import { MODE_CHOICES } from "@/apps/chat/composerModeLines";
import { buildPickerGroups } from "@/shell/composer/composerPickerGroups";
import { useLiveAgents } from "@/shell/composer/useWorkerOptions";
import { defaultChoiceForAgent, pickLabel, setPick, workerRoute, takeMenuRequest, type CodeAgentId, useComposerPick, useMenuRequest } from "@/shell/composer/composerPick";

// Built on the kit's ComposerAgentPicker: no Home look, only data, handlers and copy. Phase 1 data is fixture (composerPick.ts).

/** Where an agent with no account gets set up (Phase 1 fixture target; the Accounts page owns it later). */
export const AGENT_ACCOUNTS_PATH = "/settings/agent-accounts";

const MIDDLE_DOT = " \u00b7 ";
const NBSP = "\u00a0";
/** The closed control's words on one line: spaces are non-breaking (the kit button cannot wrap), and past `max` characters the level and model part is
 * cut with an ellipsis first, so the worker name always stays whole. */
export function fitPickerLabel(label: string, max: number): string {
  const [name = "", ...rest] = label.split(MIDDLE_DOT);
  let tail = rest.join(MIDDLE_DOT);
  if (tail && label.length > max) {
    const room = Math.max(0, max - name.length - MIDDLE_DOT.length - 1);
    tail = room > 0 ? `${tail.slice(0, room).trimEnd()}\u2026` : "\u2026";
  }
  return (tail ? `${name}${MIDDLE_DOT}${tail}` : name).replace(/ /g, NBSP);
}

/** `/model` and `/mode` open the picker by asking through the pick store. */
function useRequestedOpen(requestId: 1) {
  const [open, setOpen] = useState(false);
  const request = useMenuRequest();
  useEffect(() => { if (request === requestId && takeMenuRequest() === requestId) setOpen(true); }, [request, requestId]);
  return [open, setOpen] as const;
}

/** Everyone gets the Chat choices (the Answer style); only coding-on people get the local coder and the outside agents.
 * `locked` (a started outside-agent session) fixes the worker; its model and effort stay changeable. */
export function useComposerPickerProps(codingOn: boolean, locked: boolean) {
  const { setMode } = useContext(ThinkingModeContext);
  const capability = useContext(ThinkingModeCapabilityContext);
  const adult = useContext(ChatAgeBandContext) === "adult";
  const navigate = useNavigate();
  const { choice, permission } = useComposerPick();
  const [open, setOpen] = useRequestedOpen(1);
  const chat = !adult ? [] : MODE_CHOICES.filter((c) => (c.id === "instant" ? capability === "switchable" : capability !== "none")).map((c) => ({ id: c.id, word: c.word, line: c.line }));
  const chatWord = (id: "instant" | "thinking") => MODE_CHOICES.find((c) => c.id === id)?.word ?? id;
  const fullLabel = pickLabel(choice, chatWord);
  const phone = useIsPhoneLayout();
  const label = fitPickerLabel(fullLabel, phone ? 24 : 40);
  const agents = useLiveAgents(codingOn);
  // With a coding session open, a model, effort or Level pick on its own worker reaches that session (the next message uses it); the pick is kept when the hub refuses.
  const { sessionId } = useChatWorkspace();
  const queryClient = useQueryClient();
  const applyLive = (agent: { id: CodeAgentId }, change: { model?: string; effort?: string }) => {
    if (!sessionId || choice.kind !== "code" || choice.agent !== agent.id) return;
    const route = workerRoute(agent.id);
    const done = route ? codeApi.setWorkerChoice(route, sessionId, change) : change.model ? codeApi.setTier(sessionId, change.model as never) : undefined;
    void done?.then(() => Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] }), queryClient.invalidateQueries({ queryKey: ["code-tiers"] })]), () => undefined);
  };
  const accessible = i18n._({ id: "Who answers: {name}", message: "Who answers: {name}", values: { name: fullLabel } });
  return {
    label, ariaLabel: accessible, menuLabel: i18n._({ id: "Who answers", message: "Who answers" }), open, onOpenChange: setOpen, locked,
    ...(locked ? { lockedHint: i18n._({ id: "This session stays with {name}", message: "This session stays with {name}", values: { name: choice.kind === "code" ? (agents.find((a) => a.id === choice.agent)?.name ?? "") : "" } }) } : {}),
    groups: buildPickerGroups({
      codingOn, agents, choice, chat,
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
