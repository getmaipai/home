// FILTERS-PAGE-02: the Podcasts Filters page. One quiet toolbar of five choices, one line saying how many episodes match (with Save), the matching episodes, and the
// saved filters as small chips above. Nothing is drawn large: the choices are compact menus and the list is the page.
import { useContext, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { EpisodeRow } from "@maipai/ui/src/primitives/EpisodeRow";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { MediaHostContext } from "@maipai/ui/src/schema/mediaHost";
import { useToast } from "@maipai/ui/src/primitives/Toast";
import { api, request } from "@/lib/api";

type Choices = { status: string; copy: string; length: string; within: string; show: string };
type Episode = { id: string; title: string; meta?: string; summary?: string; thumbnail?: string | null; duration_s?: number; progress?: number };
type Saved = { id: string; title: string; summary?: string };
type Draft = Record<string, string> & { summary?: string };

const NONE: Choices = { status: "any", copy: "any", length: "any", within: "any", show: "any" };
const t = (id: string) => i18n._({ id, message: id });
const OPTIONS: Record<Exclude<keyof Choices, "show">, Array<[string, string]>> = {
  status: [["any", t("Any progress")], ["unplayed", t("Unplayed")], ["in_progress", t("In progress")]],
  copy: [["any", t("Streamed or saved")], ["saved", t("Saved on the hub")]],
  length: [["any", t("Any length")], ["u15", t("Under 15 min")], ["u30", t("Under 30 min")], ["u60", t("Under 1 hour")], ["o60", t("Over 1 hour")]],
  within: [["any", t("Any time")], ["7", t("Last 7 days")], ["30", t("Last 30 days")], ["90", t("Last 90 days")]],
};

const rowsOf = <T,>(data: unknown): T[] => (Array.isArray(data) ? data as T[] : Array.isArray((data as { rows?: unknown } | null)?.rows) ? (data as { rows: T[] }).rows : []);

export function PodcastFiltersPage() {
  const navigate = useNavigate();
  const host = useContext(MediaHostContext);
  const queryClient = useQueryClient();
  const [choices, setChoices] = useState<Choices>(NONE);
  const [savedId, setSavedId] = useState<string | null>(null);
  const { push } = useToast();
  const chosen = Object.values(choices).some((value) => value !== "any");
  const params = savedId ? { filter: savedId } : choices;
  const shows = useQuery({ queryKey: ["podcasts", "filters", "shows"], queryFn: async () => rowsOf<{ id: string; label: string }>(await api.appData("podcasts", "filter-options", { scope: "shows" })), staleTime: 60_000 });
  const saved = useQuery({ queryKey: ["podcasts", "filters", "saved"], queryFn: async () => rowsOf<Saved>(await api.appData("podcasts", "filters", {})) });
  const episodes = useQuery({ queryKey: ["podcasts", "filters", "episodes", params], queryFn: async () => rowsOf<Episode>(await api.appData("podcasts", "filter-episodes", params)), placeholderData: (previous) => previous });
  const draft = useQuery({ queryKey: ["podcasts", "filters", "draft", choices], enabled: chosen && !savedId, queryFn: async () => rowsOf<Draft>(await api.appData("podcasts", "filter-draft", choices))[0] ?? null });
  const set = (key: keyof Choices) => (value: string) => { setSavedId(null); setChoices((current) => ({ ...current, [key]: value })); };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["podcasts", "filters"] });
  const save = async () => {
    const row = draft.data;
    if (!row) return;
    try {
      const body = Object.fromEntries(["unplayed", "in_progress", "saved", "min_minutes", "max_minutes", "released_within_days", "source_id"].map((key) => [key, row[key] ?? ""]));
      const made = await request<{ filter?: { id: string } }>("/api/plugins/podcasts/filters", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      await refresh();
      if (made.filter?.id) setSavedId(made.filter.id);
    } catch (failure) { push(failure instanceof Error ? failure.message : t("The filter could not be saved. Try again.")); }
  };
  const remove = async () => {
    if (!savedId) return;
    try { await request(`/api/plugins/podcasts/filters/${encodeURIComponent(savedId)}`, { method: "DELETE" }); setSavedId(null); await refresh(); }
    catch (failure) { push(failure instanceof Error ? failure.message : t("The filter could not be deleted. Try again.")); }
  };
  const list = episodes.data ?? [];
  const showOptions: Array<[string, string]> = [["any", t("Any show")], ...(shows.data ?? []).map((row): [string, string] => [row.id, row.label])];
  const controls: Array<[keyof Choices, string, Array<[string, string]>]> = [["status", t("Progress"), OPTIONS.status], ["copy", t("Copy"), OPTIONS.copy], ["length", t("Length"), OPTIONS.length], ["within", t("Released"), OPTIONS.within], ["show", t("Show"), showOptions]];
  const active = (saved.data ?? []).find((row) => row.id === savedId);
  return (
    <div className="flex flex-col gap-4 p-4" data-testid="podcast-filters">
      {saved.data?.length ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("Saved filters")}>
          {saved.data.map((row) => <Button key={row.id} type="button" size="sm" variant={row.id === savedId ? "secondary" : "outline"} aria-pressed={row.id === savedId} onClick={() => { setChoices(NONE); setSavedId(row.id === savedId ? null : row.id); }}>{row.title}</Button>)}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("Filter choices")}>
        {controls.map(([key, label, options]) => (
          <Select key={key} value={choices[key]} onValueChange={set(key)}>
            <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
            <SelectContent>{options.map(([value, text]) => <SelectItem key={value} value={value}>{text}</SelectItem>)}</SelectContent>
          </Select>
        ))}
        {chosen || savedId ? <Button type="button" size="sm" variant="ghost" onClick={() => { setChoices(NONE); setSavedId(null); }}>{t("Clear")}</Button> : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-body text-muted-foreground" role="status">
          {active ? `${active.title} · ` : draft.data?.summary ? `${draft.data.summary} · ` : ""}
          {list.length === 1 ? t("1 episode") : i18n._({ id: "{count} episodes", message: "{count} episodes", values: { count: list.length } })}
        </p>
        {savedId ? <Button type="button" size="sm" variant="ghost" onClick={() => void remove()}>{t("Delete filter")}</Button> : draft.data ? <Button type="button" size="sm" variant="secondary" onClick={() => void save()}>{t("Save filter")}</Button> : null}
      </div>
      {list.length ? (
        <ul className="flex flex-col">
          {list.map((row) => <EpisodeRow key={row.id} title={row.title} meta={row.meta} summary={row.summary} art={row.thumbnail ?? undefined} duration={row.duration_s} progress={row.progress}
            onSelect={() => navigate("/apps/podcasts/episode", { state: { pageState: { id: row.id } } })} onPlay={() => { void host?.onPlay(row.id, row as unknown as Record<string, unknown>); }} />)}
        </ul>
      ) : episodes.isFetched ? <EmptyState icon="filter" text={t("No episodes match these choices.")} /> : null}
    </div>
  );
}
