import { createContext, useContext, useEffect, useState } from "react";
import { i18n } from "@lingui/core";
import { useQueryClient } from "@tanstack/react-query";
import { providerName, useComposerPick, type CodeAgentId } from "@/shell/composer/composerPick";
import { useWorkerUsage } from "@/shell/composer/useWorkerOptions";
import { resetWhen } from "@/shell/composer/workerUsage";

// PREP-49: a kept pick (or a session's own worker) that is out of usage cannot be sent. One definition of when, and of the words under the box.

export type HeldAgent = CodeAgentId;

/** A coding session's wire `agent_kind` as the picker names the worker. */
export const heldAgentOf = (kind: string | null | undefined): HeldAgent => (kind === "codex" ? "codex" : kind === "claude_api" ? "claude-api" : kind?.startsWith("claude") ? "claude-code" : "local");

/** The line that says why Send is off, or undefined when it is not. `agent` is an open session's worker; without one the person's pick decides. */
export function useOutHold(codingOn: boolean, agent?: HeldAgent): string | undefined {
  const { choice } = useComposerPick();
  const who = agent ?? (choice.kind === "code" ? choice.agent : "local");
  const out = useWorkerUsage(codingOn && who !== "local").find((worker) => worker.id === who)?.out;
  const client = useQueryClient();
  const [, setTick] = useState(0);
  // The moment the window resets, ask again, so Send comes back without a reload.
  useEffect(() => {
    if (!out?.until) return;
    const timer = setTimeout(() => { setTick((n) => n + 1); void client.invalidateQueries({ queryKey: ["code-worker-options"] }); }, Math.min(Date.parse(out.until) - Date.now() + 1000, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [out?.until, client]);
  if (!codingOn || !out) return undefined;
  const name = providerName(who);
  return out.until
    ? i18n._({ id: "{name} is out of usage until {when}. Switch to Local to send now.", message: "{name} is out of usage until {when}. Switch to Local to send now.", values: { name, when: resetWhen(out.until) } })
    : i18n._({ id: "{name} is out of usage and did not say when it resets. Switch to Local to send.", message: "{name} is out of usage and did not say when it resets. Switch to Local to send.", values: { name } });
}

export const OutHoldContext = createContext<string | undefined>(undefined);

/** The kit's ComposerHoldLine: the reason, one line under the box. */
export function OutHoldLine() {
  const line = useContext(OutHoldContext);
  return line ? <span role="status" data-slot="out-hold">{line}</span> : null;
}
