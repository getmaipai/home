// PREP-51 (RULES.md S6, the plan and progress of one piece of work): what the header's one icon button says. Each header draws the kit Button itself.
import { useEffect, useRef } from "react";
import { i18n } from "@lingui/core";
import { useQueryClient } from "@tanstack/react-query";
import { getIcon } from "@maipai/ui/src/icons";
import { openProgress } from "./progressEvents";
import { useWorkStatus, WORK_STATUS_KEY, type WorkRef } from "./workStatusApi";

export const ProgressIcon = getIcon("layout-list");

/** Null when there is nothing to show, so no button is drawn. `signal` is anything the screen already receives that changes when the work does. */
export function useProgressButton(workRef: WorkRef | null, signal = ""): { name: string; waiting: boolean; open: () => void } | null {
  const status = useWorkStatus(workRef);
  const client = useQueryClient();
  const seen = useRef(signal);
  useEffect(() => {
    if (seen.current === signal) return;
    seen.current = signal;
    void client.invalidateQueries({ queryKey: [WORK_STATUS_KEY] });
  }, [signal, client]);
  if (!workRef || !status.data || status.data.state === "quiet") return null;
  const waiting = status.data.needs_you.length;
  const name = waiting === 0 ? i18n._({ id: "Progress", message: "Progress" })
    : waiting === 1 ? i18n._({ id: "Progress, 1 thing needs you", message: "Progress, 1 thing needs you" })
    : i18n._({ id: "Progress, {count} things need you", message: "Progress, {count} things need you", values: { count: waiting } });
  return { name, waiting: waiting > 0, open: () => openProgress(workRef) };
}
