// MODES-HOME-03: the "Modes" section under Settings > Stack > Models. The Stack owns each feature's level and pin; this lists the Stack's records
// (`/api/ai/stack/modes`), shows whether each is Pinned or Automatic, lets an admin pin a level, and releases a pin. A level nothing applies yet
// says so, and someone the routes refuse (a 403, or the Stack down) sees no section at all.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { featureModesApi, type FeatureLevel, type FeatureModeRow } from "@/lib/featureModesApi";
import { errorLine } from "@/lib/hubReachability";

/** What the feature is called in plain words; an id nobody knows falls back to itself. */
function featureName(feature: string): string {
  switch (feature) {
    case "chat": return i18n._({ id: "Chat", message: "Chat" });
    case "coding": return i18n._({ id: "Coding", message: "Coding" });
    case "pictures": return i18n._({ id: "Pictures", message: "Pictures" });
    case "video": return i18n._({ id: "Video", message: "Video" });
    case "image": return i18n._({ id: "Image tools", message: "Image tools" });
    case "music": return i18n._({ id: "Music", message: "Music" });
    default: return feature;
  }
}

/** A level in plain words. */
function levelName(level: FeatureLevel): string {
  switch (level) {
    case "reduced": return i18n._({ id: "Reduced", message: "Reduced" });
    case "standard": return i18n._({ id: "Standard", message: "Standard" });
    case "boost": return i18n._({ id: "Boost", message: "Boost" });
    case "max": return i18n._({ id: "Max", message: "Max" });
  }
}

/** The one line under a feature: what holds it, and for how long. */
function holdLine(row: FeatureModeRow): string | null {
  if (row.state === "switching") return i18n._({ id: "Switching. This takes a few minutes.", message: "Switching. This takes a few minutes." });
  if (row.pinned) return i18n._({ id: "Pinned. Stays until released.", message: "Pinned. Stays until released." });
  if (row.mode !== "max") return null;
  if (row.releases_at === null) return i18n._({ id: "In use", message: "In use" });
  const minutes = Math.max(1, Math.ceil((row.releases_at - Date.now()) / 60_000));
  return i18n._({ id: "Automatic. Ends in {minutes} min", message: "Automatic. Ends in {minutes} min", values: { minutes } });
}

export function AiFeatureModes() {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState("");
  // Asked again every 3 s while any feature is switching, so the row settles on its own and stops as soon as none is.
  const modes = useQuery<{ modes: FeatureModeRow[] }>({ queryKey: ["feature-modes"], queryFn: () => featureModesApi.list(), refetchInterval: (query) => (query.state.data?.modes?.some((row) => row.state === "switching") ? 3_000 : false) });
  const run = useMutation({
    mutationFn: async ({ feature, level }: { feature: string; level: FeatureLevel | "release" }) => (level === "release" ? featureModesApi.release(feature) : featureModesApi.setLevel(feature, level)),
    onSuccess: () => { setProblem(""); void queryClient.invalidateQueries({ queryKey: ["feature-modes"] }); },
    onError: (error) => setProblem(errorLine(error, i18n._({ id: "That didn't work. Try again.", message: "That didn't work. Try again." }))),
  });
  // Nothing to draw before the first answer, and nothing at all for someone the routes refuse or when the Stack is down.
  if (modes.isError || !modes.data || !Array.isArray(modes.data.modes)) return null;
  const rows = modes.data.modes;
  return <section className="flex flex-col gap-2" data-testid="extra-feature-modes">
    <h3 className="font-semibold">{i18n._({ id: "Modes", message: "Modes" })}</h3>
    <p className="text-supporting">{i18n._({ id: "Pin a feature to a level and it stays there until you release it. A feature offers only the levels it really has. A feature without a pin is automatic.", message: "Pin a feature to a level and it stays there until you release it. A feature offers only the levels it really has. A feature without a pin is automatic." })}</p>
    {problem ? <Alert variant="destructive" role="alert"><AlertDescription>{problem}</AlertDescription></Alert> : null}
    <ItemGroup variant="card" aria-label={i18n._({ id: "Modes", message: "Modes" })}>
      {rows.map((row) => {
        const hold = holdLine(row);
        const busy = run.isPending || row.state === "switching";
        return <Item key={row.feature} data-testid={`feature-mode-${row.feature}`}>
          <ItemContent>
            <ItemTitle>{featureName(row.feature)}</ItemTitle>
            {hold ? <ItemDescription>{hold}</ItemDescription> : null}
            {row.levels.length === 1 ? <ItemDescription>{i18n._({ id: "Standard only. This feature has no other level to pin yet.", message: "Standard only. This feature has no other level to pin yet." })}</ItemDescription> : null}
            {row.pinned && row.enforced_note ? <ItemDescription>{row.enforced_note}</ItemDescription> : null}
            {row.state === "failed" && row.reason ? <ItemDescription>{row.reason}</ItemDescription> : null}
            {!row.max_available && row.levels.includes("max") && row.max_unavailable_reason ? <ItemDescription>{row.max_unavailable_reason}</ItemDescription> : null}
          </ItemContent>
          <ItemActions>
            <Badge variant={row.level === "standard" ? "outline" : "secondary"}>{levelName(row.level)}</Badge>
            <Badge variant={row.pinned ? "secondary" : "outline"}>{row.pinned ? i18n._({ id: "Pinned", message: "Pinned" }) : i18n._({ id: "Automatic", message: "Automatic" })}</Badge>
            {row.levels.length > 1 ? <Select value={row.level} disabled={busy} onValueChange={(level) => run.mutate({ feature: row.feature, level: level as FeatureLevel })}>
              <SelectTrigger aria-label={i18n._({ id: "{feature} level", message: "{feature} level", values: { feature: featureName(row.feature) } })}><SelectValue /></SelectTrigger>
              <SelectContent>{row.levels.map((level) => <SelectItem key={level} value={level} disabled={level === "max" && !row.max_available}>{levelName(level)}</SelectItem>)}</SelectContent>
            </Select> : null}
            <Button type="button" variant="outline" size="sm" disabled={busy || (!row.pinned && row.mode !== "max")} onClick={() => run.mutate({ feature: row.feature, level: "release" })}>{i18n._({ id: "Release", message: "Release" })}</Button>
          </ItemActions>
        </Item>;
      })}
    </ItemGroup>
  </section>;
}
