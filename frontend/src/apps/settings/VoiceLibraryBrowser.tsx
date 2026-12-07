import { i18n } from "@lingui/core";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { Card } from "@maipai/ui/src/primitives/Card";
import { Chip } from "@maipai/ui/src/primitives/Chip";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { getIcon } from "@maipai/ui/src/icons";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { Input } from "@maipai/ui/src/ui/input";
import { Progress } from "@maipai/ui/src/ui/progress";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@maipai/ui/src/ui/sheet";
import { Switch } from "@maipai/ui/src/ui/switch";
import { api, type ResolvedSetting } from "@/lib/api";
import { householdVoicesApi } from "@/lib/householdVoicesApi";
import {
  PAGE_SIZE, accentOptions, activeChips, cardTags, filterVoiceLibrary, groupByAccent, hideUnverified, pageGroups, recommendedRow, toneOptions, toneSentence, unverifiedCount, voiceWho,
  type ChipKey, type VoiceLibraryEntry,
} from "@/lib/voice/voiceLibraryFilter";
import { voicePreviewPlayer, type VoicePreviewState } from "@/lib/voice/voicePreviewPlayer";

const PlayIcon = getIcon("play");
const StopIcon = getIcon("square");
const MoreIcon = getIcon("more-horizontal");
const ChevronIcon = getIcon("chevron-down");
const Spinner = getIcon("loader");
/** The list item around a tile carries the playing highlight (a ring), because the kit card paints no border of its own here. */
const LIFT = "rounded-[var(--radius-card)] transition-shadow";
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** How far through its clip the playing voice is, 0 to 100, from when playback began (the clip's length is in the entry). Idle when nothing plays. */
function useClipPercent(startedAt: number | undefined, seconds: number | undefined): number {
  const [percent, setPercent] = useState(0);
  useEffect(() => {
    if (!startedAt || !seconds) { setPercent(0); return; }
    let frame = 0;
    const tick = () => { setPercent(Math.min(100, ((Date.now() - startedAt) / (seconds * 1000)) * 100)); frame = requestAnimationFrame(tick); };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [startedAt, seconds]);
  return percent;
}

/** What a play button shows for a voice: play, a spinner while it loads, or stop while it plays. One tap plays, the same tap stops. */
function playLook(voice: VoiceLibraryEntry, preview: VoicePreviewState) {
  const mine = preview.voiceId === voice.clip.url;
  return {
    mine,
    Icon: mine ? (preview.busy ? Spinner : StopIcon) : PlayIcon,
    spin: mine && preview.busy,
    label: mine ? i18n._({ id: "Stop {name}", message: "Stop {name}", values: { name: voice.name } }) : i18n._({ id: "Play {name}", message: "Play {name}", values: { name: voice.name } }),
    toggle: () => mine ? voicePreviewPlayer.stop() : void voicePreviewPlayer.start(voice.clip.url!),
  };
}
const progressLabel = (voice: VoiceLibraryEntry, preview: VoicePreviewState) => preview.busy ? i18n._({ id: "Loading {name}", message: "Loading {name}", values: { name: voice.name } }) : i18n._({ id: "Playing {name}", message: "Playing {name}", values: { name: voice.name } });

type Detail = { id: string; tune: boolean };
type TileProps = { voice: VoiceLibraryEntry; preview: VoicePreviewState; isUsed: boolean; busy: boolean; onUse: (voice: VoiceLibraryEntry) => void; onDetail: (detail: Detail) => void };

/** A voice in the grid: name, two tags, play, and a menu for the rest. */
function VoiceTile({ voice, preview, isUsed, busy, onUse, onDetail }: TileProps) {
  const look = playLook(voice, preview);
  const percent = useClipPercent(look.mine ? preview.startedAt : undefined, voice.clip.duration_seconds);
  return <li aria-current={look.mine ? "true" : undefined} className={LIFT + (look.mine ? " ring-2 ring-primary" : "")}>
    <Card surface="flat">
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <Button type="button" size="icon-lg" variant="secondary" aria-label={look.label} onClick={look.toggle}><look.Icon aria-hidden className={look.spin ? "animate-spin" : undefined} /></Button>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <p data-voice-name className="font-medium">{voice.name}</p>
            <div className="flex flex-wrap items-center gap-1.5">{cardTags(voice).map((t) => <Badge key={t} variant="secondary">{t}</Badge>)}{isUsed ? <Badge>{i18n._({ id: "In use", message: "In use" })}</Badge> : null}</div>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={i18n._({ id: "More for {name}", message: "More for {name}", values: { name: voice.name } })}><MoreIcon aria-hidden /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {isUsed ? <DropdownMenuItem onSelect={() => onDetail({ id: voice.id, tune: true })}>{i18n._({ id: "Fine-tune", message: "Fine-tune" })}</DropdownMenuItem> : <DropdownMenuItem disabled={busy} onSelect={() => onUse(voice)}>{i18n._({ id: "Use this voice", message: "Use this voice" })}</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => onDetail({ id: voice.id, tune: false })}>{i18n._({ id: "About this voice", message: "About this voice" })}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {look.mine ? <Progress value={percent} aria-label={progressLabel(voice, preview)} /> : null}
      </div>
    </Card>
  </li>;
}

/** One of the four large cards that lead the page: who, what it sounds like, a big play button and Use. */
function RecommendedTile({ voice, preview, isUsed, busy, onUse, onDetail }: TileProps) {
  const look = playLook(voice, preview);
  const percent = useClipPercent(look.mine ? preview.startedAt : undefined, voice.clip.duration_seconds);
  const who = voiceWho(voice);
  return <li aria-current={look.mine ? "true" : undefined} className={LIFT + (look.mine ? " ring-2 ring-primary" : "")}>
    <Card surface="flat">
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <p data-voice-name className="text-section font-semibold">{who}</p>
          <p className="min-h-[2lh] text-body text-muted-foreground">{toneSentence(voice)}</p>
        </div>
        {look.mine ? <Progress value={percent} aria-label={progressLabel(voice, preview)} /> : <span aria-hidden className="h-1" />}
        <div className="flex items-center gap-2">
          <Button type="button" size="icon" variant="default" aria-label={look.label} onClick={look.toggle}><look.Icon aria-hidden className={look.spin ? "animate-spin" : undefined} /></Button>
          <div className="min-w-0 flex-1">{isUsed
            ? <Button type="button" variant="outline" shape="pill" width="full" onClick={() => onDetail({ id: voice.id, tune: true })}>{i18n._({ id: "In use", message: "In use" })}</Button>
            : <Button type="button" variant="secondary" shape="pill" width="full" disabled={busy} aria-label={i18n._({ id: "Use {name}", message: "Use {name}", values: { name: who } })} onClick={() => onUse(voice)}>{i18n._({ id: "Use", message: "Use" })}</Button>}</div>
        </div>
      </div>
    </Card>
  </li>;
}

export function VoiceLibraryBrowser({ onNotice }: { onNotice: (line: string) => void }) {
  const client = useQueryClient();
  const library = useQuery({ queryKey: ["voice-library"], queryFn: api.voiceLibrary });
  const rows = useMemo(() => library.data?.entries ?? [], [library.data]);
  const [query, setQuery] = useState("");
  const [gender, setGender] = useState("");
  const [country, setCountry] = useState("");
  const [tone, setTone] = useState("");
  const [showUnverified, setShowUnverified] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  // The home voice made for each library voice the person has picked: library id to voice id.
  const [used, setUsed] = useState<Map<string, string>>(new Map());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [liveliness, setLiveliness] = useState("");
  const [pitch, setPitch] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [preview, setPreview] = useState<VoicePreviewState>(voicePreviewPlayer.getState());
  useEffect(() => { const unsubscribe = voicePreviewPlayer.subscribe(setPreview); return () => { unsubscribe(); voicePreviewPlayer.stop(); }; }, []);

  const accents = useMemo(() => accentOptions(rows), [rows]);
  const tones = useMemo(() => toneOptions(rows), [rows]);
  const chips = activeChips({ gender, country, tone }, { countries: accents });
  const searching = query.trim() !== "" || chips.length > 0;
  const matched = useMemo(() => filterVoiceLibrary(rows, { q: query, gender, country, tone }), [rows, query, gender, country, tone]);
  const hidden = unverifiedCount(matched);
  const visible = showUnverified ? matched : hideUnverified(matched);
  // The Recommended row leads the page and steps aside while the person is searching or filtering.
  const row = useMemo(() => searching ? [] : recommendedRow(rows), [rows, searching]);
  const grid = useMemo(() => visible.filter((voice) => !row.includes(voice)), [visible, row]);
  const page = pageGroups(groupByAccent(grid), shown);
  const open = detail ? rows.find((voice) => voice.id === detail.id) ?? null : null;
  const openVoiceId = open ? used.get(open.id) ?? null : null;
  const hearing = openVoiceId !== null && preview.voiceId === openVoiceId;
  const filterMenus: { key: ChipKey; label: string; value: string; options: { value: string; label: string }[] }[] = [
    { key: "gender", label: i18n._({ id: "Gender", message: "Gender" }), value: gender, options: [{ value: "woman", label: i18n._({ id: "Woman", message: "Woman" }) }, { value: "man", label: i18n._({ id: "Man", message: "Man" }) }] },
    { key: "country", label: i18n._({ id: "Accent", message: "Accent" }), value: country, options: accents.map((a) => ({ value: a.code, label: a.label })) },
    ...(tones.length > 0 ? [{ key: "tone" as const, label: i18n._({ id: "Tone", message: "Tone" }), value: tone, options: tones.map((t) => ({ value: t, label: capital(t) })) }] : []),
  ];

  const setFilter = (key: ChipKey, value: string) => { setShown(PAGE_SIZE); (key === "gender" ? setGender : key === "country" ? setCountry : setTone)(value); };
  const clear = () => { setQuery(""); setGender(""); setCountry(""); setTone(""); setShown(PAGE_SIZE); };
  const openDetail = (next: Detail) => { setLiveliness(""); setPitch(""); setSaveError(null); setDetail(next); };

  async function use(voice: VoiceLibraryEntry) {
    setActionError(null); setBusyId(voice.id);
    try {
      const result = await api.selectCatalogVoice(voice.id) as unknown as ResolvedSetting | undefined;
      await Promise.all([client.invalidateQueries({ queryKey: ["stack-voices"] }), client.invalidateQueries({ queryKey: ["household-voices"] })]);
      setUsed((old) => new Map(old).set(voice.id, typeof result?.value === "string" ? result.value : voice.id));
      onNotice(i18n._({ id: "{name} is now your voice. You can change it any time.", message: "{name} is now your voice. You can change it any time.", values: { name: voice.name } }));
    } catch (cause) { setActionError(cause instanceof Error ? cause.message : i18n._({ id: "Could not add this voice. Try again.", message: "Could not add this voice. Try again." })); }
    finally { setBusyId(null); }
  }

  async function saveTuning() {
    if (!openVoiceId || !open) return;
    setSaving(true); setSaveError(null);
    try {
      await householdVoicesApi.update(openVoiceId, { ...(liveliness !== "" ? { temperature: Number(liveliness) } : {}), ...(pitch !== "" ? { pitchSemitones: Number(pitch) } : {}) });
      await Promise.all([client.invalidateQueries({ queryKey: ["stack-voices"] }), client.invalidateQueries({ queryKey: ["household-voices"] })]);
      onNotice(i18n._({ id: "Saved. {name} now sounds the way you set it.", message: "Saved. {name} now sounds the way you set it.", values: { name: open.name } }));
      setDetail(null);
    } catch (cause) { setSaveError(cause instanceof Error ? cause.message : i18n._({ id: "Could not save that. Try again.", message: "Could not save that. Try again." })); }
    finally { setSaving(false); }
  }

  return <div className="flex flex-col gap-6">
    <AsyncState data={library.data} error={library.isError} isFetching={library.isFetching} onRetry={() => void library.refetch()} errorMessage={i18n._({ id: "Could not load voices. Try again.", message: "Could not load voices. Try again." })} loadingLabel={i18n._({ id: "Loading voices", message: "Loading voices" })}>
      {() => rows.length === 0 ? <p className="text-body text-muted-foreground">{i18n._({ id: "No voices to browse yet. Install the Voice library from Apps, or make a voice from a recording on the Clone tab.", message: "No voices to browse yet. Install the Voice library from Apps, or make a voice from a recording on the Clone tab." })}</p> : <>
        {row.length > 0 ? <section aria-label={i18n._({ id: "Recommended", message: "Recommended" })} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1"><h3 className="text-section font-semibold">{i18n._({ id: "Recommended", message: "Recommended" })}</h3><p className="text-body text-muted-foreground">{i18n._({ id: "Four voices to start with. Tap play to hear one.", message: "Four voices to start with. Tap play to hear one." })}</p></div>
          <ul className="grid grid-cols-2 gap-3 xl:grid-cols-4">{row.map((voice) => <RecommendedTile key={voice.id} voice={voice} preview={preview} isUsed={used.has(voice.id)} busy={busyId === voice.id} onUse={use} onDetail={openDetail} />)}</ul>
        </section> : null}

        <section aria-label={i18n._({ id: "All voices", message: "All voices" })} className="flex flex-col gap-4">
          <div className="flex flex-col gap-3">
            {row.length > 0 ? <h3 className="text-section font-semibold">{i18n._({ id: "All voices", message: "All voices" })}</h3> : null}
            <Input type="search" aria-label={i18n._({ id: "Search voices", message: "Search voices" })} placeholder={i18n._({ id: "Search by name, accent or tone", message: "Search by name, accent or tone" })} value={query} onChange={(event) => { setQuery(event.target.value); setShown(PAGE_SIZE); }} />
            <div className="flex flex-wrap items-center gap-2">
              {filterMenus.map((menu) => <DropdownMenu key={menu.key}>
                <DropdownMenuTrigger asChild><Button type="button" variant={menu.value ? "secondary" : "outline"} size="sm" shape="pill">{menu.label}<ChevronIcon aria-hidden /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuRadioGroup value={menu.value || "any"} onValueChange={(next) => setFilter(menu.key, next === "any" ? "" : next)}>
                    <DropdownMenuRadioItem value="any">{i18n._({ id: "Any", message: "Any" })}</DropdownMenuRadioItem>
                    {menu.options.map((option) => <DropdownMenuRadioItem key={option.value} value={option.value}>{option.label}</DropdownMenuRadioItem>)}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>)}
              {searching ? <Button type="button" variant="ghost" size="sm" onClick={clear}>{i18n._({ id: "Clear all", message: "Clear all" })}</Button> : null}
            </div>
            {chips.length > 0 ? <div role="group" aria-label={i18n._({ id: "Filters in use", message: "Filters in use" })} className="flex flex-wrap gap-2">
              {chips.map((chip) => <Chip key={chip.key} onRemove={() => setFilter(chip.key, "")} removeLabel={i18n._({ id: "Remove {name}", message: "Remove {name}", values: { name: chip.label } })}>{chip.label}</Chip>)}
            </div> : null}
          </div>
          {actionError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={actionError} /> : null}
          {preview.error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={preview.error} /> : null}
          <p aria-live="polite" className="text-body text-muted-foreground">{i18n._({ id: "{count} voices", message: "{count} voices", values: { count: page.total } })}</p>
          {page.total === 0
            ? <p className="text-body text-muted-foreground">{i18n._({ id: "No voices match. Clear the search or a filter and try again.", message: "No voices match. Clear the search or a filter and try again." })}</p>
            : page.groups.map((group) => <div key={group.key} className="flex flex-col gap-3">
              <h4 className="text-row font-semibold">{group.key === "other" ? i18n._({ id: "Accent not stated", message: "Accent not stated" }) : group.title}</h4>
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{group.entries.map((voice) => <VoiceTile key={voice.id} voice={voice} preview={preview} isUsed={used.has(voice.id)} busy={busyId === voice.id} onUse={use} onDetail={openDetail} />)}</ul>
            </div>)}
          {page.hasMore ? <div className="flex justify-center"><Button type="button" variant="outline" shape="pill" onClick={() => setShown((old) => old + PAGE_SIZE)}>{i18n._({ id: "Show more ({count} left)", message: "Show more ({count} left)", values: { count: page.left } })}</Button></div> : null}
          {unverifiedCount(rows) > 0 ? <div className="flex items-center gap-3">
            <Switch id="voice-library-unverified" checked={showUnverified} onCheckedChange={(on) => { setShowUnverified(on); setShown(PAGE_SIZE); }} />
            <label htmlFor="voice-library-unverified" className="text-body">{i18n._({ id: "Show voices with an accent we could not confirm ({count})", message: "Show voices with an accent we could not confirm ({count})", values: { count: hidden } })}</label>
          </div> : null}
        </section>
        {(library.data?.sources ?? []).map((source) => <p key={source.id} className="text-supporting text-muted-foreground">{source.attribution}</p>)}
      </>}
    </AsyncState>

    {/* Everything a person rarely needs stays off the page: where the voice comes from and, once it is theirs, liveliness and pitch. */}
    <Sheet open={open !== null} onOpenChange={(next) => { if (!next && !saving) setDetail(null); }}>
      <SheetContent>
        {open ? <>
          <SheetHeader>
            <SheetTitle>{open.name}</SheetTitle>
            <SheetDescription>{detail?.tune ? i18n._({ id: "Change how this voice sounds. You can leave a box empty to keep it as it is.", message: "Change how this voice sounds. You can leave a box empty to keep it as it is." }) : i18n._({ id: "Where this voice comes from.", message: "Where this voice comes from." })}</SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-6 px-4 pb-4">
            {detail?.tune && openVoiceId ? <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="voice-tune-liveliness" className="text-body">{i18n._({ id: "Liveliness", message: "Liveliness" })}</label>
                <Input id="voice-tune-liveliness" type="number" min={0.1} max={2} step={0.05} placeholder={i18n._({ id: "Engine default", message: "Engine default" })} value={liveliness} onChange={(event) => setLiveliness(event.target.value)} disabled={saving} />
                <p className="text-supporting text-muted-foreground">{i18n._({ id: "0.1 to 2. Higher is livelier and also raises the pitch.", message: "0.1 to 2. Higher is livelier and also raises the pitch." })}</p>
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="voice-tune-pitch" className="text-body">{i18n._({ id: "Pitch", message: "Pitch" })}</label>
                <Input id="voice-tune-pitch" type="number" min={-12} max={12} step={0.5} placeholder="0" value={pitch} onChange={(event) => setPitch(event.target.value)} disabled={saving} />
                <p className="text-supporting text-muted-foreground">{i18n._({ id: "Semitones, -12 to 12. A negative number lowers the voice.", message: "Semitones, -12 to 12. A negative number lowers the voice." })}</p>
              </div>
              {saveError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={saveError} /> : null}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" shape="pill" onClick={() => hearing ? voicePreviewPlayer.stop() : void voicePreviewPlayer.start(openVoiceId)}>{hearing ? i18n._({ id: "Stop", message: "Stop" }) : i18n._({ id: "Hear it", message: "Hear it" })}</Button>
                <Button type="button" shape="pill" disabled={saving || (liveliness === "" && pitch === "")} onClick={() => void saveTuning()}>{i18n._({ id: "Save", message: "Save" })}</Button>
              </div>
            </div> : null}
            {detail?.tune ? <h3 className="text-section font-semibold">{i18n._({ id: "About this voice", message: "About this voice" })}</h3> : null}
            <dl className="flex flex-col gap-3 text-body" aria-label={i18n._({ id: "Where this voice comes from", message: "Where this voice comes from" })}>
              <div><dt className="font-medium">{i18n._({ id: "Collection", message: "Collection" })}</dt><dd className="text-muted-foreground">{open.source.corpus}</dd></div>
              {open.source.speaker_id ? <div><dt className="font-medium">{i18n._({ id: "Speaker", message: "Speaker" })}</dt><dd className="text-muted-foreground">{open.source.speaker_id}</dd></div> : null}
              <div><dt className="font-medium">{i18n._({ id: "License", message: "License" })}</dt><dd className="text-muted-foreground">{open.licence}</dd></div>
              <div><dt className="font-medium">{i18n._({ id: "Credit", message: "Credit" })}</dt><dd className="text-muted-foreground">{open.attribution}</dd></div>
            </dl>
          </div>
        </> : null}
      </SheetContent>
    </Sheet>
  </div>;
}
