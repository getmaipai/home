import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export function companionHeaderLine(activity: readonly { title: string; state: string; needs_you?: boolean }[]): string | undefined {
  const waiting = activity.find((item) => item.needs_you);
  if (waiting) return `Needs you: ${waiting.title}`;
  const working = activity.find((item) => item.state === "running" || item.state === "queued");
  return working ? `Working on: ${working.title}` : undefined;
}

export function useCompanionHeader(companionId: string | null | undefined, enabled = true) {
  const query = useQuery({
    queryKey: ["companion-dock-activity", companionId ?? null],
    queryFn: () => api.companionActivity(companionId!),
    enabled: enabled && Boolean(companionId),
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const line = useMemo(() => companionHeaderLine(query.data?.activity.filter((item) => item.kind !== "chat") ?? []), [query.data]);
  return { line };
}
