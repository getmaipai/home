// PICTURE-TOOLS-HOME, then FEATURE-TOOLS-TAB-01 (owner decision, 2026-12-02): the Stack's "tools" parts (image editor, FFmpeg, Chromaprint, Look and the
// rest) are drawn in the Tools tab of the feature that uses each one, not in one "Picture tools" block. Settings > Stack > Models is where a person puts
// them on this computer. Home only forwards: `/api/components` answers the rows, install and uninstall do the work, and the Stack's own sentence explains
// anything that stopped. A tool no feature claims is drawn once, under "More", as "Other tools", so nothing is ever hidden.
import { i18n } from "@lingui/core";
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { componentsApi, type ComponentRow, type ComponentsOverview } from "@/lib/componentsApi";
import { errorLine } from "@/lib/hubReachability";

/** Where one tool stands, in one word; the percent comes along while it downloads. */
function stateWord(row: ComponentRow): string {
  switch (row.state) {
    case "installed": return i18n._({ id: "Installed", message: "Installed" });
    case "installing": return row.percent === null ? i18n._({ id: "Installing", message: "Installing" }) : i18n._({ id: "Installing {percent}%", message: "Installing {percent}%", values: { percent: Math.round(row.percent) } });
    case "failed": return i18n._({ id: "Failed", message: "Failed" });
    case "notInstalled": return i18n._({ id: "Not installed", message: "Not installed" });
  }
}

/** Which features use each tool part (by the Stack's part id). A feature id is one of the Models page's feature cards. */
const TOOL_FEATURES: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^image-tools$/, ["pictures"]],
  [/^seedvr2/, ["pictures", "video"]],
  [/^ffmpeg$/, ["video", "music", "voice"]],
  [/^(fpcalc|shazam-signature)$/, ["music"]],
  [/^liveportrait$/, ["voice"]],
  [/^starter-voices$/, ["voice"]],
  [/^tool-look$/, ["vision"]],
  [/^sponsorsieve/, ["stt"]],
];
export function toolFeaturesOf(row: ComponentRow): readonly string[] {
  return TOOL_FEATURES.find(([pattern]) => pattern.test(row.id))?.[1] ?? [];
}

/** One row per tool, as plain data to render: drawn straight into an `ItemGroup` by the caller (no Home component wraps a kit Element, rule 9). */
function toolItems(rows: readonly ComponentRow[], run: (id: string, action: "install" | "uninstall") => void, busy: boolean) {
  return rows.map((row) => {
    const installed = row.state === "installed";
    return <Item key={row.id} data-testid={`picture-tool-${row.id}`}>
      <ItemContent>
        <ItemTitle>{row.label}</ItemTitle>
        <ItemDescription>{row.summary}</ItemDescription>
        {row.state === "failed" && row.failure ? <ItemDescription>{row.failure}</ItemDescription> : null}
        {!installed && !row.can_install && row.install_block ? <ItemDescription>{row.install_block}</ItemDescription> : null}
      </ItemContent>
      <ItemActions>
        <Badge variant={installed ? "secondary" : "outline"}>{stateWord(row)}</Badge>
        {installed
          ? (row.can_uninstall ? <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => run(row.id, "uninstall")}>{i18n._({ id: "Remove", message: "Remove" })}</Button> : null)
          : <Button type="button" variant="outline" size="sm" disabled={busy || !row.can_install} onClick={() => run(row.id, "install")}>{i18n._({ id: "Install", message: "Install" })}</Button>}
      </ItemActions>
    </Item>;
  });
}

/** The tool parts the Stack lists, ready to hand to the Models page: `forFeature` is its `featureTools`, `other` is the parts no feature claims. */
export function useAiToolParts(): { forFeature: (feature: string) => ReactNode; other: ReactNode } {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState("");
  // Asked again every 3 s while any tool is downloading, so the percent climbs on its own and stops as soon as none is.
  const parts = useQuery<ComponentsOverview>({ queryKey: ["components"], queryFn: () => componentsApi.list(), refetchInterval: (query) => (query.state.data?.components?.some((row) => row.state === "installing") ? 3_000 : false) });
  const run = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: "install" | "uninstall" }) => (action === "install" ? componentsApi.install(id) : componentsApi.uninstall(id)),
    onSuccess: () => { setProblem(""); void queryClient.invalidateQueries({ queryKey: ["components"] }); },
    onError: (error) => setProblem(errorLine(error, i18n._({ id: "That didn't work. Try again.", message: "That didn't work. Try again." }))),
  });
  const tools = (Array.isArray(parts.data?.components) ? parts.data!.components : []).filter((row) => row.group === "tools");
  const act = (id: string, action: "install" | "uninstall") => run.mutate({ id, action });
  const alert = problem ? <Alert variant="destructive" role="alert"><AlertDescription>{problem}</AlertDescription></Alert> : null;
  const forFeature = (feature: string): ReactNode => {
    const rows = tools.filter((row) => toolFeaturesOf(row).includes(feature));
    // VOICES-02b3: the Stack lists the starter voices only once their clips are pinned and checked; until then say so plainly (no button, no model words).
    const pending = feature === "voice" && parts.isSuccess && !(parts.data?.components ?? []).some((row) => row.id === "starter-voices");
    if (rows.length === 0 && !pending) return null;
    return <section className="flex flex-col gap-2" data-testid={`feature-tools-${feature}`}>
      <p className="text-supporting">{i18n._({ id: "Helpers this feature uses. Put them on this computer here.", message: "Helpers this feature uses. Put them on this computer here." })}</p>
      {alert}
      <ItemGroup variant="card" aria-label={i18n._({ id: "Tools", message: "Tools" })} data-testid={`tools-${feature}`}>{toolItems(rows, act, run.isPending)}{pending ? <Item data-testid="starter-voices-pending">
        <ItemContent>
          <ItemTitle>{i18n._({ id: "Starter voices", message: "Starter voices" })}</ItemTitle>
          <ItemDescription>{i18n._({ id: "Eleven ready-made voices to choose from. They are not ready yet: each one is still being listened to and checked. They will show up here to install when they are.", message: "Eleven ready-made voices to choose from. They are not ready yet: each one is still being listened to and checked. They will show up here to install when they are." })}</ItemDescription>
        </ItemContent>
        <ItemActions><Badge variant="outline">{i18n._({ id: "Not ready yet", message: "Not ready yet" })}</Badge></ItemActions>
      </Item> : null}</ItemGroup>
    </section>;
  };
  const rest = tools.filter((row) => toolFeaturesOf(row).length === 0);
  const other = rest.length === 0 ? null : <section className="flex flex-col gap-2" data-testid="other-tools">{alert}<ItemGroup variant="card" aria-label={i18n._({ id: "Other tools", message: "Other tools" })} data-testid="tools-other">{toolItems(rest, act, run.isPending)}</ItemGroup></section>;
  return { forFeature, other };
}
