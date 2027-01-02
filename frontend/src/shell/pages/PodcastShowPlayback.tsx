import { useState } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { getIcon } from "@maipai/ui/src/icons";
import { request } from "@/lib/api";

const SlidersIcon = getIcon("sliders-horizontal");

const t = (id: string) => i18n._({ id, message: id });

export type ShowPlayback = { speed: number | null; skip_intro_s: number; skip_outro_s: number; keep_latest: number | null };

const SPEEDS = [1, 1.2, 1.5, 1.75, 2];
const SKIPS = [0, 15, 30, 60, 90];
const KEEPS = [3, 5, 10];

/** One show's own speed, intro and ending skip, and how many new episodes the hub keeps. A change is saved as it is chosen. */
export function PodcastShowPlayback({ sourceId, playback, onSaved }: { sourceId: string; playback: ShowPlayback; onSaved: () => Promise<void> }) {
  const [failed, setFailed] = useState(false);
  const save = async (patch: Record<string, unknown>) => {
    setFailed(false);
    try {
      await request<unknown>("/api/plugins/podcasts/source", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source_id: sourceId, ...patch }) });
      await onSaved();
    } catch { setFailed(true); }
  };
  const seconds = (value: number) => value === 0 ? t("Off") : i18n._({ id: "{count} seconds", message: "{count} seconds", values: { count: value } });
  const group = (label: string, current: string, options: Array<[string, string]>, choose: (value: string) => void) => <DropdownMenuGroup>
    <DropdownMenuLabel>{label}</DropdownMenuLabel>
    <DropdownMenuRadioGroup value={current} onValueChange={choose}>{options.map(([value, text]) => <DropdownMenuRadioItem key={value} value={value}>{text}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup>
  </DropdownMenuGroup>;
  const name = t("Playback and saving for this show");
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button type="button" variant="secondary" size="icon" aria-label={name} title={name}><SlidersIcon aria-hidden="true" className="size-4" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {group(t("Speed"), String(playback.speed ?? "default"), [["default", t("Your usual speed")], ...SPEEDS.map((value): [string, string] => [String(value), `${value}x`])], (value) => void save({ speed: value === "default" ? null : Number(value) }))}
        <DropdownMenuSeparator />
        {group(t("Skip the start"), String(playback.skip_intro_s), SKIPS.map((value) => [String(value), seconds(value)]), (value) => void save({ skip_intro_s: Number(value) }))}
        <DropdownMenuSeparator />
        {group(t("Skip the end"), String(playback.skip_outro_s), SKIPS.map((value) => [String(value), seconds(value)]), (value) => void save({ skip_outro_s: Number(value) }))}
        <DropdownMenuSeparator />
        {group(t("Save new episodes on the hub"), String(playback.keep_latest ?? "none"), [["none", t("Off")], ...KEEPS.map((value): [string, string] => [String(value), i18n._({ id: "Keep the newest {count}", message: "Keep the newest {count}", values: { count: value } })])], (value) => void save({ auto: value === "none" ? { save: "none" } : { save: "audio", keep_latest: Number(value) } }))}
      </DropdownMenuContent>
    </DropdownMenu>
    {failed ? <p role="alert" className="text-body text-muted-foreground">{t("That change was not saved. Try again.")}</p> : null}
  </>;
}
