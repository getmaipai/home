// PREP-51: the one read behind the Progress button and panel (backend/src/routes/workStatus.ts). Thin: the hub derives the plan and counts it.
import { useQuery } from "@tanstack/react-query";
import type { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";
import type { WorkStatusStep } from "@maipai/spec/gen/ts/work-status-step.js";
import { request } from "@/lib/api";

export type WorkRef = { kind: string; id: string };
export const WORK_STATUS_KEY = "work-status";

const query = (ref: WorkRef, extra: Record<string, string> = {}) => new URLSearchParams({ kind: ref.kind, id: ref.id, ...extra }).toString();

export const workStatusApi = {
  read: async (ref: WorkRef) => {
    const status = await request<WorkStatus>(`/api/work-status?${query(ref, { filter: "all" })}`);
    // An answer that is not a record reads like a refusal: no button, never a crashed header.
    if (!Array.isArray(status?.needs_you)) throw new Error("Not a progress record");
    return status;
  },
  steps: (ref: WorkRef, task: string) => request<{ steps: WorkStatusStep[] }>(`/api/work-status/steps?${query(ref, { task })}`),
  output: (ref: WorkRef, output: string, offset: number) => request<{ text: string; next_offset: number | null }>(`/api/work-status/output?${query(ref, { ref: output, offset: String(offset) })}`),
};

/** No interval: the streams that carry a change invalidate WORK_STATUS_KEY. A refusal reads as nothing to show. */
export function useWorkStatus(ref: WorkRef | null) {
  return useQuery({ queryKey: [WORK_STATUS_KEY, ref?.kind, ref?.id], queryFn: () => workStatusApi.read(ref!), enabled: ref !== null, retry: false, refetchInterval: false });
}
