// MODES-HOME-03: the "Modes" section under Settings > Stack > Models. The Stack owns each feature's mode; this lists the Stack's records
// (`/api/ai/stack/modes`) and offers the one action that fits: turn Max on, or release it. A feature with no Max switch says why beside a
// disabled button, and someone the routes refuse (a 403, or the Stack down) sees no section at all.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { featureModesApi, type FeatureModeRow } from "@/lib/featureModesApi";
import { errorLine } from "@/lib/hubReachability";

/** What the feature is called in plain words; an id nobody knows falls back to itself. */
function featureName(feature: string): string {
  switch (feature) {
    case "chat": return i18n._({ id: "Chat", message: "Chat" });
    case "coding": return i18n._({ id: "Coding", message: "Coding" });
    case "picture": return i18n._({ id: "Pictures", message: "Pictures" });
    case "image": return i18n._({ id: "Image tools", message: "Image tools" });
    case "music": return i18n._({ id: "Music", message: "Music" });
    default: return feature;
  }
}

/** Where one feature stands, in one word. */
function stateWord(row: FeatureModeRow): string {
  switch (row.state) {
    case "switching": return i18n._({ id: "Switching", message: "Switching" });
    case "failed": return i18n._({ id: "Failed", message: "Failed" });
    case "stable": return row.mode === "max" ? i18n._({ id: "Max", message: "Max" }) : i18n._({ id: "Normal", message: "Normal" });
  }
}

/** While Max runs, how long it will keep running; the Stack's own hold decides the wording. */
function maxHoldLine(row: FeatureModeRow): string | null {
  if (row.mode !== "max") return null;
  if (row.pinned) return i18n._({ id: "Stays on until released", message: "Stays on until released" });
  if (row.releases_at === null) return i18n._({ id: "In use", message: "In use" });
  const minutes = Math.max(1, Math.ceil((row.releases_at - Date.now()) / 60_000));
  return i18n._({ id: "Ends in {minutes} min", message: "Ends in {minutes} min", values: { minutes } });
}

export function AiFeatureModes() {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState("");
  // Asked again every 3 s while any feature is switching, so the row settles on its own and stops as soon as none is.
  const modes = useQuery<{ modes: FeatureModeRow[] }>({ queryKey: ["feature-modes"], queryFn: () => featureModesApi.list(), refetchInterval: (query) => (query.state.data?.modes?.some((row) => row.state === "switching") ? 3_000 : false) });
  const run = useMutation({
    mutationFn: async ({ feature, action }: { feature: string; action: "max" | "release" }) => (action === "max" ? featureModesApi.setMax(feature) : featureModesApi.release(feature)),
    onSuccess: () => { setProblem(""); void queryClient.invalidateQueries({ queryKey: ["feature-modes"] }); },
    onError: (error) => setProblem(errorLine(error, i18n._({ id: "That didn't work. Try again.", message: "That didn't work. Try again." }))),
  });
  // Nothing to draw before the first answer, and nothing at all for someone the routes refuse or when the Stack is down.
  if (modes.isError || !modes.data || !Array.isArray(modes.data.modes)) return null;
  const rows = modes.data.modes;
  return <section className="flex flex-col gap-2" data-testid="extra-feature-modes">
    <h3 className="font-semibold">{i18n._({ id: "Modes", message: "Modes" })}</h3>
    <p className="text-supporting">{i18n._({ id: "Some features can take over the computer for a while so they run at their best. Turn one on here, or release it when you are done.", message: "Some features can take over the computer for a while so they run at their best. Turn one on here, or release it when you are done." })}</p>
    {problem ? <Alert variant="destructive" role="alert"><AlertDescription>{problem}</AlertDescription></Alert> : null}
    <ItemGroup variant="card" aria-label={i18n._({ id: "Modes", message: "Modes" })}>
      {rows.map((row) => {
        const atMax = row.mode === "max";
        const hold = maxHoldLine(row);
        return <Item key={row.feature} data-testid={`feature-mode-${row.feature}`}>
          <ItemContent>
            <ItemTitle>{featureName(row.feature)}</ItemTitle>
            {hold ? <ItemDescription>{hold}</ItemDescription> : null}
            {row.state === "failed" && row.reason ? <ItemDescription>{row.reason}</ItemDescription> : null}
            {!row.max_available && row.max_unavailable_reason ? <ItemDescription>{row.max_unavailable_reason}</ItemDescription> : null}
          </ItemContent>
          <ItemActions>
            <Badge variant={atMax ? "secondary" : "outline"}>{stateWord(row)}</Badge>
            {atMax
              ? <Button type="button" variant="outline" size="sm" disabled={run.isPending} onClick={() => run.mutate({ feature: row.feature, action: "release" })}>{i18n._({ id: "Release", message: "Release" })}</Button>
              : <Button type="button" variant="outline" size="sm" disabled={run.isPending || !row.max_available} onClick={() => run.mutate({ feature: row.feature, action: "max" })}>{i18n._({ id: "Turn on Max", message: "Turn on Max" })}</Button>}
          </ItemActions>
        </Item>;
      })}
    </ItemGroup>
  </section>;
}
