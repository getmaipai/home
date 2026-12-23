import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Item, ItemContent, ItemDescription, ItemGroup } from "@maipai/ui/src/dashboard/components/ui/item";

// MEM-05: when quiet saving switched itself off because the person kept deleting what it learned, Memory settings
// say so in one plain line. Turning the switch back on clears the line (it re-reads while the line is showing).
export function QuietSavingOffNotice() {
  const status = useQuery({ queryKey: ["memory", "quiet-status"], queryFn: () => api.memoryQuietStatus(), refetchInterval: (query) => (query.state.data?.message ? 2000 : false) });
  if (!status.data?.message) return null;
  return <><ItemGroup variant="card"><Item size="setting"><ItemContent><ItemDescription clamp={false}>{i18n._({ id: "Turned off because you kept deleting what I learned. Turn it back on any time.", message: "Turned off because you kept deleting what I learned. Turn it back on any time." })}</ItemDescription></ItemContent></Item></ItemGroup></>;
}
