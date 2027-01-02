import { useQuery } from "@tanstack/react-query";
import { api, type StatusAppsResponse } from "@/lib/api";

export const STATUS_APPS_QUERY_KEY = ["status-apps"] as const;

/** UI-SPEED-04: every open tab polls this 116 KB answer. All well: every 30 s (was 15); something is not working: every 10 s (was 5),
 * so a recovery still shows quickly. The status board beside it already reads every 30 s. */
export function statusAppsPollMs(data: unknown): number {
  return Array.isArray(data) && data.some((app: { state?: string }) => app.state !== "operational") ? 10_000 : 30_000;
}

export function useStatusApps() {
  return useQuery<StatusAppsResponse>({
    queryKey: STATUS_APPS_QUERY_KEY,
    queryFn: () => api.statusApps(),
    retry: false,
    refetchInterval: (query) => statusAppsPollMs(query.state.data),
  });
}
