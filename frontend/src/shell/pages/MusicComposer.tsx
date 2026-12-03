// The Music side of the one composer (ONE-COMPOSER-01). The kit's PromptBar draws the panel from the mode records that
// `musicComposerMode.ts` builds: the mode pill picks Song, Sound effect, Voiceover, Band, Album or Style, and each mode brings its own
// placeholder, chips (every setting is reachable through one chip popover), Presets, song or file slot and primary button.
// What the kit has no slot for sits under it as one Custom section made of kit parts: lyrics with structure tags, a title, style chips
// and the advanced settings (takes, seed, key, tempo). It is one composer with one drawer, not a second composer.
// Create runs the same path as the generate_music tool (POST /api/music/songs), so every field here is a tool argument too.
import { i18n } from "@lingui/core";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { PromptBar } from "@maipai/ui/src/elements/prompt-bar";
import { Button } from "@maipai/ui/src/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@maipai/ui/src/ui/collapsible";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Slider } from "@maipai/ui/src/ui/slider";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@maipai/ui/src/ui/toggle-group";
import { Chip } from "@maipai/ui/src/primitives/Chip";
import { useToast } from "@maipai/ui/src/primitives/Toast";
import { getIcon } from "@maipai/ui/src/icons";
import { api, request } from "@/lib/api";
import { useComposerModes } from "@/shell/composer/composerModes";
import { musicApi, type MusicCard, type SongPlan } from "@/lib/musicApi";
import { MAKE_SONG_ADULT_LINE, NO_MUSIC_ENGINE_LINE } from "./MakeSongPage";
import { COLLECTION, createBody as recordBody, editPath } from "./MusicStudioPages";
import { stemsAddress } from "./musicAddresses";
import { VoiceResults, useVoiceMode } from "./MusicVoiceCreate";
import { RECORD_MAKES, fieldOf, isMake, musicModes, musicQuality, type Make } from "./musicComposerMode";
import { householdVoicesApi } from "@/lib/householdVoicesApi";
import {
  BPM_MAX, BPM_MIN, EMPTY_FORM, EMPTY_SOUND, KEYS, STARTER_STYLE_CHIPS, STRUCTURE_TAGS, setStarter,
  applyDraft, createBlocker, createBody, editBlocker, editBody, formatFit, formLikeSong, insertStructureTag, lintStyle, recordBlocker, soundBody, surpriseSeed, toggleTag, undoDraft,
  type CreateForm, type DraftState, type EditChange, type RecordKind, type SoundForm, type Takes, type Tier,
} from "./musicCreateForm";

type StyleRow = { id: string; title?: string };
type BandRow = { id: string; name?: string };
const AUTO = "auto";
const ChevronDown = getIcon("chevron-down");
const CopyIcon = getIcon("copy");
const ClearIcon = getIcon("x");
const WIDE = "(min-width: 1024px)";
const wideScreen = (): boolean => { try { return window.matchMedia(WIDE).matches; } catch { return false; } };
const text = (error: unknown, fallback: string): string => (error instanceof Error && error.message ? error.message : fallback);
const AUDIO_FILE = /\.(mp3|m4a|wav|aac|ogg|flac)$/i;
export const BRING_LINE = () => i18n._({ id: "Add one audio file under 40 MB: mp3, m4a, wav, aac, ogg or flac.", message: "Add one audio file under 40 MB: mp3, m4a, wav, aac, ogg or flac." });

/** One grouped block of the Custom section: a quiet title and its body. */
function Block({ title, hint, children, testId, actions }: { title: string; hint?: string; children: React.ReactNode; testId?: string; actions?: React.ReactNode }) {
  return <section className="bg-muted/40 flex flex-col gap-3 rounded-xl p-3" data-testid={testId}>
    <header className="flex flex-col gap-0.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-muted-foreground text-supporting font-semibold uppercase">{title}</h3>
        {actions ? <div className="flex flex-wrap items-center gap-1">{actions}</div> : null}
      </div>
      {hint ? <p className="text-muted-foreground text-supporting">{hint}</p> : null}
    </header>
    {children}
  </section>;
}

export interface MusicComposerProps {
  /** The address's query string: `style` and `band` preselect a saved sound; `like` and `seed` fill the form from a made song ("Make another like this"). */
  search?: string;
  /** The style chips picked, held by the page so the starter tiles under the composer can add to them. */
  tags: string[];
  onTags: (next: string[]) => void;
  /** Called with the job id once the song or sound is started. */
  onMade: (id: string) => void;
  adult?: boolean;
  /** Told the mode on first render and on every change, so the page's heading can follow it. */
  onMakeChange?: (make: Make) => void;
}

export function MusicComposer({ search = "", tags, onTags, onMade, adult = true, onMakeChange }: MusicComposerProps) {
  const { push } = useToast();
  const prefill = new URLSearchParams(search);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [make, setMake] = useState<Make>(isMake(prefill.get("make")) ? (prefill.get("make") as Make) : "song");
  const [change, setChange] = useState<EditChange>("restyle");
  const [householdVoice, setHouseholdVoice] = useState("");
  const [form, setFormState] = useState<CreateForm>({ ...EMPTY_FORM, styleId: prefill.get("style"), bandId: prefill.get("band") });
  const [sound, setSoundState] = useState<SoundForm>(EMPTY_SOUND);
  const [custom, setCustom] = useState(wideScreen);
  const [reference, setReference] = useState<{ id: string; name: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [making, setMaking] = useState(false);
  const [problem, setProblem] = useState("");
  // MUSIC-CREATE-PREVIEW: Home writes the song sheet into the fields and waits; `written` keeps what Undo puts back, `fit` is how the words fit the song.
  const [drafting, setDrafting] = useState(false);
  const [written, setWritten] = useState<{ next: DraftState; previous: DraftState } | null>(null);
  const [fit, setFit] = useState<SongPlan | null>(null);
  const [tipsOpen, setTipsOpen] = useState(false);
  const lyricsRef = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const sourcePicker = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<CreateForm>) => setFormState((current) => ({ ...current, ...patch }));
  const status = useQuery({ queryKey: ["music-status"], queryFn: () => musicApi.status(), staleTime: 10_000, retry: false });
  const styles = useQuery({ queryKey: ["music-made", "song_style"], queryFn: () => request<StyleRow[]>("/api/music/styles?scope=all"), staleTime: 15_000, enabled: adult });
  const bands = useQuery({ queryKey: ["music-made", "band"], queryFn: () => request<BandRow[]>("/api/music/bands"), staleTime: 15_000, enabled: adult });
  const voice = useVoiceMode(make === "voice");
  const householdVoices = useQuery({ queryKey: ["household-voices"], queryFn: () => householdVoicesApi.list(), enabled: adult && !!reference, staleTime: 30_000 });
  const like = prefill.get("like");
  const likeSeed = prefill.get("seed");
  const liked = useQuery({ queryKey: ["music-song", like], queryFn: ({ signal }) => musicApi.card(like!, signal), enabled: !!like, staleTime: 60_000 });
  const filled = useRef<string | null>(null);
  useEffect(() => {
    const song: MusicCard | undefined = liked.data;
    if (!like || !song || filled.current === like) return;
    filled.current = like;
    setFormState((current) => ({ ...current, ...formLikeSong({ ...song, seed: likeSeed ? Number(likeSeed) : song.seed }), styleId: current.styleId, bandId: current.bandId }));
    setCustom(true);
  }, [like, likeSeed, liked.data]);
  // The address is the mode: a plain /create is Song again, and a new address drops the words, the problem and the brought song of the old one.
  const lastSearch = useRef(search);
  useEffect(() => {
    const next = new URLSearchParams(search).get("make");
    setMake(isMake(next) ? next : "song");
    if (lastSearch.current === search) return;
    lastSearch.current = search;
    setFormState((current) => ({ ...current, idea: "" }));
    setProblem("");
    setReference(null);
  }, [search]);
  useEffect(() => { onMakeChange?.(make); }, [make, onMakeChange]);
  useEffect(() => { const params = new URLSearchParams(search); setFormState((current) => ({ ...current, styleId: params.get("style") ?? current.styleId, bandId: params.get("band") ?? current.bandId })); }, [search]);

  // Home and Chat carry the chips as the hub's record names them (chip ids from `GET /api/composer/modes`): read each one once, when the page opens with them.
  const carried = useRef(false);
  useEffect(() => {
    const params = new URLSearchParams(search);
    if (carried.current || !["prompt", "tier", "vocals", "language", "length", "starter", "seconds", "loop", "stick", "takes", "song"].some((key) => params.has(key))) return;
    carried.current = true;
    const length = params.get("length"), tier = params.get("tier"), takes = Number(params.get("takes"));
    setFormState((current) => ({
      ...current, ...(params.get("prompt") ? { idea: params.get("prompt")! } : {}), ...(tier === "boost" || tier === "max" ? { tier } : {}),
      instrumental: params.get("vocals") === "instrumental", language: params.get("language") ?? "", length: length === "quick" || length === "full" ? length : "",
      ...(takes === 1 || takes === 2 || takes === 3 ? { takes } : {}),
    }));
    const starter = params.get("starter");
    if (starter) onTags(setStarter(tags, starter));
    setSoundState((current) => ({ seconds: params.get("seconds") ?? current.seconds, loop: params.get("loop") === "on", stick: params.get("stick") === "surprise" ? "surprise" : "words" }));
    const ref = params.get("song");
    if (ref) { setReference({ id: ref, name: i18n._({ id: "Your song", message: "Your song" }) }); void api.libraryFile(ref).then((file) => setReference((current) => (current?.id === ref ? { id: ref, name: file.name ?? current.name } : current)), () => {}); }
  }, [search, onTags, tags]);

  const withTags: CreateForm = { ...form, tags };
  const latest = useRef({ form, tags });
  latest.current = { form, tags };
  const engineMissing = status.data ? !(make === "sound" ? status.data.can_make_sound ?? status.data.can_make : status.data.can_make) : false;
  const blocked = status.isError ? text(status.error, "") : "";
  const noun = make === "sound" ? "sound" : "song";
  const recordKind = RECORD_MAKES.includes(make) ? (make as RecordKind) : null;
  const blocker = !adult ? MAKE_SONG_ADULT_LINE()
    : make === "voice" ? voice.blocker
      : recordKind ? (making ? i18n._({ id: "Saving…", message: "Saving…" }) : recordBlocker(recordKind, form.idea))
        : make === "song" && reference ? (engineMissing ? NO_MUSIC_ENGINE_LINE() : making || uploading ? i18n._({ id: "Your song is being started.", message: "Your song is being started." }) : editBlocker(change, describe(withTags), householdVoice))
          : createBlocker(withTags, { engineMissing, statusPending: status.isPending, making: making || uploading, adult, blocked }, { adult: MAKE_SONG_ADULT_LINE(), engine: NO_MUSIC_ENGINE_LINE() }, noun);
  const limits = status.data?.limits ?? null;
  const tips = lintStyle(tags, form.language, form.bpm);
  const draftOff = !adult || engineMissing || drafting || making || uploading;

  // The words fit line: how long a song these words make and how many lines would be cut. Advice only; it never changes the blocker.
  const lyricsText = form.lyrics, lengthAsked = form.length;
  useEffect(() => {
    if (make !== "song" || reference || form.instrumental || !adult || !lyricsText.trim()) { setFit(null); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      musicApi.planSong({ lyrics: lyricsText, ...(lengthAsked ? { length: lengthAsked } : {}) }, controller.signal)
        .then((plan) => { if (!controller.signal.aborted) setFit(plan); }, () => { if (!controller.signal.aborted) setFit(null); });
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [make, reference, form.instrumental, adult, lyricsText, lengthAsked]);

  /** Write the title, words, style, tempo and key into the fields. Nothing is made: that waits for Make. */
  const writeSheet = (surprise: boolean) => {
    if (draftOff) return;
    const idea = form.idea.trim();
    if (!surprise && idea.length < 3) { push(i18n._({ id: "Say what the song is about first, or press Surprise me.", message: "Say what the song is about first, or press Surprise me." })); return; }
    setDrafting(true); setProblem("");
    const now = latest.current;
    musicApi.draftSong({
      idea: surprise ? "" : idea, ...(surprise ? { theme_seed: surpriseSeed() } : {}), ...(now.form.language ? { language: now.form.language } : {}), ...(now.form.length ? { length: now.form.length } : {}),
      ...(now.tags.length ? { tags: now.tags } : {}), ...(now.form.instrumental ? { instrumental: true } : {}),
    }).then((sheet) => {
      const applied = applyDraft(latest.current.form, latest.current.tags, sheet);
      setWritten(applied); setFormState(applied.next.form); onTags(applied.next.tags); setCustom(true);
    }).catch((error: unknown) => { console.error(error); setProblem(text(error, i18n._({ id: "Home could not write that. Try again or write your own.", message: "Home could not write that. Try again or write your own." }))); })
      .finally(() => setDrafting(false));
  };
  const undoSheet = () => {
    if (!written) return;
    const back = undoDraft(latest.current, written);
    setFormState(back.form); onTags(back.tags); setWritten(null);
  };
  /** Any change the person makes to the words ends the "written for you" note. */
  const setLyrics = (lyrics: string) => { set({ lyrics }); setWritten(null); };

  const upload = async (picked: File) => {
    setProblem("");
    if (!AUDIO_FILE.test(picked.name) || picked.size > 40 * 1024 * 1024) { setProblem(BRING_LINE()); return; }
    setUploading(true);
    try {
      const body = new FormData(); body.append("file", picked, picked.name);
      const result = await request<{ id: string; name: string }>("/api/library/upload", { method: "POST", body });
      setReference({ id: result.id, name: result.name || picked.name });
    } catch (error) { console.error(error); setProblem(BRING_LINE()); }
    finally { setUploading(false); }
  };

  const create = () => {
    if (blocker) { if (!making) push(blocker); return; }
    if (make === "voice") { voice.run(); return; }
    setMaking(true); setProblem("");
    const failure = (error: unknown) => { const line = text(error, noun === "song" ? i18n._({ id: "Home could not start the song. Check the request and try again.", message: "Home could not start the song. Check the request and try again." }) : i18n._({ id: "Home could not start the sound. Check the request and try again.", message: "Home could not start the sound. Check the request and try again." })); setProblem(line); push(line); };
    if (recordKind) {
      const patch = recordKind === "band" ? { name: form.idea } : { title: form.idea };
      request<{ id: string }>(`/api/music/${COLLECTION[recordKind]}`, { method: "POST", body: JSON.stringify(recordBody(recordKind, patch)) })
        .then((made) => { void queryClient.invalidateQueries({ queryKey: ["music-made"] }); set({ idea: "" }); push(i18n._({ id: "{kind, select, band {Saved. Your band is in My creations.} album {Saved. Your album is in My creations.} other {Saved. Your style is in My creations.}}", message: "{kind, select, band {Saved. Your band is in My creations.} album {Saved. Your album is in My creations.} other {Saved. Your style is in My creations.}}", values: { kind: recordKind } })); navigate(editPath(recordKind, made.id)); })
        .catch((error: unknown) => { const line = text(error, i18n._({ id: "{kind, select, band {That band was not saved. Try again.} album {That album was not saved. Try again.} other {That style was not saved. Try again.}}", message: "{kind, select, band {That band was not saved. Try again.} album {That album was not saved. Try again.} other {That style was not saved. Try again.}}", values: { kind: recordKind } })); setProblem(line); push(line); })
        .finally(() => setMaking(false));
      return;
    }
    const done = (card: MusicCard) => { setFormState((current) => ({ ...EMPTY_FORM, tier: current.tier, styleId: current.styleId, bandId: current.bandId })); onTags([]); setReference(null); if (change === "stems" && reference) navigate(stemsAddress(card.id)); else onMade(card.id); };
    const run = make === "sound" ? musicApi.makeSound(soundBody(form.idea, sound, form.takes))
      : reference ? musicApi.editFromFile(editBody(reference.id, change, describe(withTags), householdVoice))
        : musicApi.makeSong(createBody(withTags));
    run.then(done).catch((error: unknown) => { console.error(error); failure(error); }).finally(() => setMaking(false));
  };
  const addStructure = (tag: string) => {
    const box = lyricsRef.current;
    const start = box?.selectionStart ?? form.lyrics.length, end = box?.selectionEnd ?? form.lyrics.length;
    const next = insertStructureTag(form.lyrics, start, end, tag);
    setLyrics(next.text);
    requestAnimationFrame(() => { lyricsRef.current?.focus(); lyricsRef.current?.setSelectionRange(next.caret, next.caret); });
  };

  const composerRecords = useComposerModes().modes;
  const tiers: readonly Tier[] = status.data?.tiers ?? ["standard"];
  const input = {
    make, form: withTags, sound, tiers, records: composerRecords,
    styles: Array.isArray(styles.data) ? styles.data : [], bands: Array.isArray(bands.data) ? bands.data : [],
    change, householdVoice, householdVoices: Array.isArray(householdVoices.data?.voices) ? householdVoices.data!.voices : [], setChange, setHouseholdVoice, voice, onPickSource: () => sourcePicker.current?.click(),
    reference, referenceReason: adult ? (uploading ? i18n._({ id: "Adding your song.", message: "Adding your song." }) : "") : MAKE_SONG_ADULT_LINE(),
    setForm: set, setSound: (patch: Partial<SoundForm>) => setSoundState((current) => ({ ...current, ...patch })),
    onPickReference: () => picker.current?.click(), onClearReference: () => setReference(null), onTags,
    onClear: () => (make === "voice" ? voice.clear() : set({ idea: "" })),
  };
  const modes = musicModes(input);
  const mode = modes.find((one) => one.id === make)!;
  const shown = fieldOf(input);
  const setField = (next: string) => { if (!shown.typed) return; if (make === "voice") voice.setScript(next); else set({ idea: next }); };
  const copy = (value: string, what: string) => {
    const write = navigator.clipboard?.writeText(value);
    if (!write) { push(i18n._({ id: "Home could not copy the {what}. Select the text and copy it by hand.", message: "Home could not copy the {what}. Select the text and copy it by hand.", values: { what } })); return; }
    write.then(() => push(i18n._({ id: "Copied.", message: "Copied." })), () => push(i18n._({ id: "Home could not copy the {what}. Select the text and copy it by hand.", message: "Home could not copy the {what}. Select the text and copy it by hand.", values: { what } })));
  };
  const fieldActions = (kind: "lyrics" | "styles", value: string, off: boolean, clear: () => void) => {
    const names = kind === "lyrics"
      ? { copy: i18n._({ id: "Copy lyrics", message: "Copy lyrics" }), clear: i18n._({ id: "Clear lyrics", message: "Clear lyrics" }), what: i18n._({ id: "lyrics", message: "lyrics" }) }
      : { copy: i18n._({ id: "Copy styles", message: "Copy styles" }), clear: i18n._({ id: "Clear styles", message: "Clear styles" }), what: i18n._({ id: "styles", message: "styles" }) };
    return <>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={names.copy} title={names.copy} disabled={off || !value} onClick={() => copy(value, names.what)}><CopyIcon aria-hidden /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={names.clear} title={names.clear} disabled={off || !value} onClick={clear}><ClearIcon aria-hidden /></Button>
    </>;
  };
  const detailedLine = form.takes > 1 && make === "song" ? i18n._({ id: "{count} songs are made one after another, about a minute each, and show on one card you can step through.", message: "{count} songs are made one after another, about a minute each, and show on one card you can step through.", values: { count: form.takes } }) : "";

  return <>
    <PromptBar
      label={make === "sound" ? i18n._({ id: "Describe the sound", message: "Describe the sound" }) : make === "voice" ? i18n._({ id: "Script", message: "Script" }) : recordKind ? i18n._({ id: "Name", message: "Name" }) : i18n._({ id: "Describe your song", message: "Describe your song" })}
      value={shown.value} onValueChange={setField} maxLength={make === "voice" ? 2000 : recordKind ? 200 : make === "sound" ? 600 : 1200}
      layout="chat" modes={modes} mode={make} onModeChange={(next) => { if (isMake(next)) { setMake(next); setProblem(""); } }} quality={make === "song" && !reference && composerRecords.find((record) => record.id === "song")?.quality ? musicQuality(input) : undefined}
      onSubmit={create} busy={making || voice.making} disabledReason={blocker} error={(make === "voice" ? voice.problem : problem) || null} submitLabel={mode.primaryLabel}
    />
    <input ref={sourcePicker} type="file" hidden accept="audio/*,video/*" data-testid="voice-source-input" onChange={(event) => { const picked = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (picked) void voice.addSource(picked); }} />
    <input ref={picker} type="file" hidden accept=".mp3,.m4a,.wav,.aac,.ogg,.flac,audio/*" data-testid="music-reference-input" onChange={(event) => { const picked = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (picked) void upload(picked); }} />
    {tags.length ? <div className="flex flex-wrap gap-2" role="group" aria-label={i18n._({ id: "Picked styles", message: "Picked styles" })} data-testid="music-picked-styles">
      {tags.map((name) => <Chip key={name} onRemove={() => onTags(toggleTag(tags, name))} removeLabel={i18n._({ id: "Remove {name}", message: "Remove {name}", values: { name } })}>{name}</Chip>)}
    </div> : null}
    {make === "sound" && status.data?.sound_model ? <p className="text-muted-foreground text-supporting" data-testid="music-sound-powered-by">{i18n._({ id: "Sound effects are Powered by Stability AI.", message: "Sound effects are Powered by Stability AI." })}</p> : null}
    {detailedLine ? <p className="text-muted-foreground text-supporting" role="status">{detailedLine}</p> : null}
    {make === "song" && !reference ? <Collapsible open={custom} onOpenChange={setCustom} data-testid="music-custom">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="sm" aria-expanded={custom}>{i18n._({ id: "Custom", message: "Custom" })}<span className="text-muted-foreground font-normal">{i18n._({ id: "Your own words, a title, styles, seed", message: "Your own words, a title, styles, seed" })}</span><ChevronDown className={custom ? "rotate-180" : ""} aria-hidden /></Button>
        </CollapsibleTrigger>
        {status.data ? <Chip tone="quiet" data-testid="music-engine-pill"><span className={engineMissing ? "bg-destructive size-2 rounded-full" : "bg-primary size-2 rounded-full"} aria-hidden />{engineMissing ? i18n._({ id: "No music model", message: "No music model" }) : i18n._({ id: "Engine ready", message: "Engine ready" })}</Chip> : null}
      </div>
      <CollapsibleContent>
        <div className="mt-3 grid items-start gap-3 lg:grid-cols-2">
          <Block title={i18n._({ id: "Lyrics", message: "Lyrics" })} hint={form.instrumental ? i18n._({ id: "No lyrics. Home composes and plays without a voice.", message: "No lyrics. Home composes and plays without a voice." }) : form.lyrics.trim() ? i18n._({ id: "Put each section tag on its own line.", message: "Put each section tag on its own line." }) : i18n._({ id: "Put each section tag on its own line. Leave it empty and Home writes the words when you press Make, or press Write it for me to see them first.", message: "Put each section tag on its own line. Leave it empty and Home writes the words when you press Make, or press Write it for me to see them first." })} testId="music-lyrics-block"
            actions={<>
              <Button type="button" variant="outline" size="sm" disabled={draftOff} onClick={() => writeSheet(false)}>{drafting ? i18n._({ id: "Writing…", message: "Writing…" }) : i18n._({ id: "Write it for me", message: "Write it for me" })}</Button>
              <Button type="button" variant="outline" size="sm" disabled={draftOff} onClick={() => writeSheet(true)}>{i18n._({ id: "Surprise me", message: "Surprise me" })}</Button>
              {fieldActions("lyrics", form.lyrics, form.instrumental, () => setLyrics(""))}
            </>}>
            {written ? <p className="text-muted-foreground text-supporting flex flex-wrap items-center gap-2" role="status" data-testid="music-draft-note">
              {i18n._({ id: "Written for you. Edit anything, then press Make.", message: "Written for you. Edit anything, then press Make." })}
              <Button type="button" variant="ghost" size="sm" onClick={undoSheet}>{i18n._({ id: "Undo", message: "Undo" })}</Button>
            </p> : null}
            <div className="flex flex-wrap gap-2" role="group" aria-label={i18n._({ id: "Add a part", message: "Add a part" })}>
              {STRUCTURE_TAGS.map((tag) => <Chip key={tag} tone="quiet" onClick={() => addStructure(tag)}>{`[${tag}]`}</Chip>)}
            </div>
            <Textarea ref={lyricsRef} aria-label={i18n._({ id: "Lyrics", message: "Lyrics" })} fill="surface" rows={8} maxLength={4000} disabled={form.instrumental} value={form.lyrics} onChange={(event) => setLyrics(event.currentTarget.value)}
              placeholder={form.instrumental ? i18n._({ id: "Instrumental", message: "Instrumental" }) : i18n._({ id: "[Verse]\nWrite your own words here, a line at a time.\n\n[Chorus]\nOr leave this empty and Home writes them.", message: "[Verse]\nWrite your own words here, a line at a time.\n\n[Chorus]\nOr leave this empty and Home writes them." })} />
            {fit && !form.instrumental && form.lyrics.trim() ? <p className="text-muted-foreground text-supporting" role="status" data-testid="music-fit-line">{formatFit(fit)}</p> : null}
          </Block>
          <div className="flex flex-col gap-3">
            <Block title={i18n._({ id: "Title", message: "Title" })}>
              <Input aria-label={i18n._({ id: "Title", message: "Title" })} maxLength={200} value={form.title} onChange={(event) => set({ title: event.currentTarget.value })} placeholder={i18n._({ id: "Home picks one if you leave this empty", message: "Home picks one if you leave this empty" })} />
            </Block>
            <Block title={i18n._({ id: "Styles", message: "Styles" })} hint={i18n._({ id: "Genre, mood, the voice, instruments and tempo. Home reads it word for word.", message: "Genre, mood, the voice, instruments and tempo. Home reads it word for word." })} testId="music-styles-panel"
              actions={fieldActions("styles", tags.join(", "), false, () => onTags([]))}>
              <div className="flex flex-wrap gap-2" role="group" aria-label={i18n._({ id: "Styles", message: "Styles" })}>
                {tags.filter((name) => !(STARTER_STYLE_CHIPS as readonly string[]).includes(name)).map((name) => <Chip key={name} selected onClick={() => onTags(toggleTag(tags, name))}>{name}</Chip>)}
                {STARTER_STYLE_CHIPS.slice(0, 8).map((name) => <Chip key={name} selected={tags.includes(name)} onClick={() => onTags(toggleTag(tags, name))}>{name}</Chip>)}
              </div>
              {tips.length ? <Collapsible open={tipsOpen} onOpenChange={setTipsOpen} data-testid="music-style-tips">
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" aria-expanded={tipsOpen}>{i18n._({ id: "Style suggestions ({count})", message: "Style suggestions ({count})", values: { count: tips.length } })}<ChevronDown className={tipsOpen ? "rotate-180" : ""} aria-hidden /></Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="text-muted-foreground text-supporting mt-2 flex list-disc flex-col gap-1 pl-5">{tips.map((tip) => <li key={tip.id}>{tip.text}</li>)}</ul>
                </CollapsibleContent>
              </Collapsible> : null}
            </Block>
          </div>
          <Block title={i18n._({ id: "Advanced", message: "Advanced" })}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label id="song-takes-label">{i18n._({ id: "Songs to make", message: "Songs to make" })}</Label>
                <ToggleGroup type="single" variant="outline" value={String(form.takes)} onValueChange={(next) => { if (next === "1" || next === "2" || next === "3") set({ takes: Number(next) as Takes }); }} aria-labelledby="song-takes-label">
                  {[1, 2, 3].map((count) => <ToggleGroupItem key={count} value={String(count)} aria-label={i18n._({ id: "{count, plural, one {# take} other {# takes}}", message: "{count, plural, one {# take} other {# takes}}", values: { count } })}>{count}</ToggleGroupItem>)}
                </ToggleGroup>
                <p className="text-muted-foreground text-supporting">{limits ? i18n._({ id: "Up to {minutes, plural, one {# minute} other {# minutes}} on this computer.", message: "Up to {minutes, plural, one {# minute} other {# minutes}} on this computer.", values: { minutes: Math.floor(limits.max_seconds / 60) } }) : i18n._({ id: "Each take is a different song from the same words.", message: "Each take is a different song from the same words." })}</p>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="song-seed">{i18n._({ id: "Seed", message: "Seed" })}</Label>
                <div className="flex gap-2">
                  <Input id="song-seed" inputMode="numeric" value={form.seed} onChange={(event) => set({ seed: event.currentTarget.value.replace(/[^0-9]/g, "") })} placeholder={i18n._({ id: "Random", message: "Random" })} aria-describedby="song-seed-hint" />
                  <Button type="button" variant="outline" disabled={!form.seed} onClick={() => set({ seed: "" })}>{i18n._({ id: "Random", message: "Random" })}</Button>
                </div>
                <p id="song-seed-hint" className="text-muted-foreground text-supporting">{i18n._({ id: "The same seed with the same words makes a very similar song.", message: "The same seed with the same words makes a very similar song." })}</p>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="song-key">{i18n._({ id: "Key", message: "Key" })}</Label>
                <Select value={form.key || AUTO} onValueChange={(next) => set({ key: !next || next === AUTO ? "" : next })}>
                  <SelectTrigger id="song-key" width="full"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value={AUTO}>{i18n._({ id: "Auto", message: "Auto" })}</SelectItem>{KEYS.map((one) => <SelectItem key={one} value={one}>{one}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2"><Label id="song-bpm-label">{i18n._({ id: "Tempo (BPM)", message: "Tempo (BPM)" })}</Label><span className="text-supporting tabular-nums" data-testid="song-bpm-value">{form.bpm > 0 ? form.bpm : i18n._({ id: "Auto", message: "Auto" })}</span></div>
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1"><Slider aria-labelledby="song-bpm-label" min={BPM_MIN - 1} max={BPM_MAX} step={1} value={[form.bpm > 0 ? form.bpm : BPM_MIN - 1]} onValueChange={(next) => set({ bpm: (next[0] ?? 0) < BPM_MIN ? 0 : next[0]! })} /></div>
                  <Button type="button" variant="outline" size="sm" disabled={form.bpm === 0} onClick={() => set({ bpm: 0 })}>{i18n._({ id: "Auto", message: "Auto" })}</Button>
                </div>
              </div>
            </div>
          </Block>
        </div>
      </CollapsibleContent>
    </Collapsible> : null}
    {make === "voice" ? <VoiceResults results={voice.results} /> : null}
  </>;
}

function describe(form: CreateForm): string { return createBody(form).idea; }
