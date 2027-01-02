import { i18n } from "@lingui/core";
// MP-U4: the Music player bar. It is the shell's one bottom bar for a song made in Music, placed exactly where the global mini player is (same
// slot, same phone clearance above the nav) and drawn by the kit Player: `mini` is the bar, `audio` is the expanded player with the cover,
// the karaoke lyrics, shuffle and repeat. This file adds what Music needs beside them: the waveform seek bar, time, volume, shuffle and
// repeat on the bar, Open in Studio, and the keys. The song list, the details and the Studio all press play on `musicPlayer`; the bar only draws it.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Player } from "@maipai/ui/src/primitives/Player";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@maipai/ui/src/ui/drawer";
import { Equalizer } from "@maipai/ui/src/elements/equalizer";
import { Slider } from "@maipai/ui/src/ui/slider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@maipai/ui/src/ui/tabs";
import { Popover, PopoverContent, PopoverTrigger } from "@maipai/ui/src/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { useToast } from "@maipai/ui/src/primitives/Toast";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { getIcon } from "@maipai/ui/src/icons";
import { useAudioSession } from "@/shell/audioSessionContext";
import { useMediaDock } from "@/shell/mediaHost";
import { getPlayMode, nextRepeat, setPlayMode, usePlayMode } from "@/shell/media/playMode";
import { clock } from "@/shell/media/NowPlayingStage";
import { VisualizerMenu } from "@/shell/media/VisualizerMenu";
import { SleepMenu } from "@/shell/media/SleepMenu";
import { useVisualizerEnabled } from "@/shell/media/AudioVisualizer";
import { studioAddress } from "@/shell/pages/musicAddresses";
import { musicPlayer, useMusicClock, useMusicPlayer, useMusicRate, useMusicVolume } from "./musicPlayer";
import type { Track } from "./musicQueue";
import { request } from "@/lib/api";
import { youtubeMusicTracks, youtubeRadio } from "./musicHandoff";
import { WaveformSeek, usePeaks } from "./WaveformSeek";
import { musicPaneTabs, useTrackArtwork } from "./MusicQueuePane";
import { say } from "./MusicQueuePane.helpers";
import { isMusicTab, musicPane, QUEUE_TAB, useMusicPane, type MusicPaneTab } from "./musicPane";
import { useMediaAnalyser } from "@/shell/media/useMediaAnalyser";
import { createSpectrum } from "./musicSpectrum";
import { MusicPendingBar } from "./MusicPendingBar";
import { useLike } from "./musicLike";
import { useLyricsFollow } from "./useLyricsFollow";
import { EQ_PRESETS, playerAudioAvailable } from "@/lib/media/audioGraph";
import { applyEqSettings, boundedBandGains, EQ_FREQUENCIES, loadEqSettings, saveEqSettings, type EqSettings } from "./musicEq";
import { skipAtTime, type SkipRange } from "./youtubeMusicSkips";
import { useMusicDj } from "@/shell/musicDj";

const icon = (name: string, className?: string) => { const One = getIcon(name); return <One aria-hidden="true" {...(className ? { className } : {})} />; };

/** What the bar says when Next has nowhere to go. */
export const LAST_SONG_LINE = () => i18n._({ id: "No playable songs are left. Check the song files and try again.", message: "No playable songs are left. Check the song files and try again." });

/** True for a key press that belongs to a text box, a menu or a slider, which the player keys must leave alone. */
export function keyBelongsToControl(target: EventTarget | null, key: string): boolean {
  const node = target as HTMLElement | null;
  if (!node || typeof node.closest !== "function") return false;
  if (node.isContentEditable || node.closest('input, textarea, select, [role="menu"], [role="menuitem"], [role="listbox"], [role="combobox"], [role="slider"], [role="dialog"]:not([data-music-expanded])')) return true;
  return key === " " && !!node.closest('button, a, [role="button"]');
}

/** Space, Left, Right, Up, Down, M, N and P for the song that is loaded. */
export interface MusicShortcutActions {
  next: () => void;
  previous: () => void;
  like: () => void;
  shuffle: () => void;
  repeat: () => void;
  equalizer: () => void;
  shortcuts: () => void;
}

export function useMusicKeys(enabled: boolean, actions: MusicShortcutActions) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (keyBelongsToControl(event.target, key)) return;
      // Inside the kit Player its own handler already takes Space, the arrows and M.
      const inPlayer = !!(event.target as HTMLElement | null)?.closest?.('[data-slot="player"]');
      const ownByKit = inPlayer && !event.shiftKey && (key === " " || key === "ArrowLeft" || key === "ArrowRight" || key === "m");
      if (ownByKit) return;
      const volume = musicPlayer.volume();
      if (key === " ") musicPlayer.playPause();
      else if (event.shiftKey && key === "ArrowLeft") actions.previous();
      else if (event.shiftKey && key === "ArrowRight") actions.next();
      else if (key === "ArrowLeft") musicPlayer.seekBy(-5);
      else if (key === "ArrowRight") musicPlayer.seekBy(5);
      else if (key === "ArrowUp") musicPlayer.setVolume(volume.volume + 0.05);
      else if (key === "ArrowDown") musicPlayer.setVolume(volume.volume - 0.05);
      else if (key === "m") musicPlayer.toggleMute();
      else if (key === "l") actions.like();
      else if (key === "s") actions.shuffle();
      else if (key === "r") actions.repeat();
      else if (key === "e") actions.equalizer();
      else if (key === "?") actions.shortcuts();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, actions]);
}

/** The Open in Studio button for a song (a value, not a component: the Button is drawn where it is used). */
const studioButton = (track: Track) => track.songId
  ? <Button asChild variant="ghost" size="icon" data-testid="music-bar-studio"><Link to={studioAddress(track.songId)} aria-label={i18n._({ id: "Open in Studio", message: "Open in Studio" })} title={i18n._({ id: "Open in Studio", message: "Open in Studio" })}>{icon("external-link")}</Link></Button>
  : null;

const SPEEDS = [0.75, 1, 1.25, 1.5] as const;

/** The playback speed: a trigger showing the speed ("1x") and chips for the common ones (a value, not a component: the Popover is drawn where it is used). */
const speedControl = (rate: number) => {
  const label = i18n._({ id: "Playback speed", message: "Playback speed" });
  return <Popover>
    <PopoverTrigger asChild><Button type="button" variant="ghost" size="sm" data-testid="music-bar-speed" aria-label={label} title={label}>{`${rate}x`}</Button></PopoverTrigger>
    <PopoverContent align="end" aria-label={label}>
      <div className="flex flex-wrap items-center gap-2">
        {SPEEDS.map((speed) => <Button key={speed} type="button" size="sm" variant={rate === speed ? "secondary" : "ghost"} aria-pressed={rate === speed} onClick={() => musicPlayer.setRate(speed)}>{`${speed}x`}</Button>)}
        <Button type="button" size="sm" variant="ghost" onClick={() => musicPlayer.setRate(1)}>{i18n._({ id: "Reset", message: "Reset" })}</Button>
      </div>
    </PopoverContent>
  </Popover>;
};

/** The song file as a download (a value, not a component: the Button is drawn where it is used). */
const downloadButton = (track: Track) => {
  const label = i18n._({ id: "Download", message: "Download" });
  return <Button asChild variant="ghost" size="icon" data-testid="music-bar-download"><a href={track.url} download aria-label={label} title={label}>{icon("download")}</a></Button>;
};

function PlayModeButtons() {
  const mode = usePlayMode();
  const repeatLabel = mode.repeat === "one" ? i18n._({ id: "Repeat one song", message: "Repeat one song" }) : mode.repeat === "all" ? i18n._({ id: "Repeat all songs", message: "Repeat all songs" }) : i18n._({ id: "Repeat off", message: "Repeat off" });
  return <>
    <Button type="button" variant="ghost" size="icon" aria-label={i18n._({ id: "Shuffle", message: "Shuffle" })} aria-pressed={mode.shuffle} className={mode.shuffle ? "text-primary" : undefined} onClick={() => setPlayMode({ shuffle: !getPlayMode().shuffle })}>{icon("shuffle")}</Button>
    <Button type="button" variant="ghost" size="icon" aria-label={repeatLabel} aria-pressed={mode.repeat !== "off"} className={mode.repeat !== "off" ? "text-primary" : undefined} onClick={() => setPlayMode({ repeat: nextRepeat(getPlayMode().repeat) })}>{icon(mode.repeat === "one" ? "repeat-1" : "repeat")}</Button>
  </>;
}

/** Follows the active line of the expanded lyrics. Its own component so the frame clock re-draws only this. */
function LyricsFollow({ track, children }: { track: Track; children: (resume: () => void) => ReactNode }) {
  const { time } = useMusicClock();
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useEffect(() => { setRoot(document.querySelector<HTMLElement>("[data-music-expanded]")); }, []);
  const follow = useLyricsFollow(root, track.timed, time, (seconds) => musicPlayer.seek(seconds));
  return follow.following ? null : children(follow.resume);
}

const SHORTCUTS = [
  ["Space", i18n._({ id: "Play or pause", message: "Play or pause" })],
  ["← / →", i18n._({ id: "Seek 5 seconds", message: "Seek 5 seconds" })],
  ["Shift + ← / →", i18n._({ id: "Previous or next song", message: "Previous or next song" })],
  ["↑ / ↓", i18n._({ id: "Raise or lower volume", message: "Raise or lower volume" })],
  ["M", i18n._({ id: "Mute or unmute", message: "Mute or unmute" })],
  ["L", i18n._({ id: "Like or unlike", message: "Like or unlike" })],
  ["S", i18n._({ id: "Toggle shuffle", message: "Toggle shuffle" })],
  ["R", i18n._({ id: "Change repeat", message: "Change repeat" })],
  ["E", i18n._({ id: "Open equalizer", message: "Open equalizer" })],
  ["?", i18n._({ id: "Show keyboard shortcuts", message: "Show keyboard shortcuts" })],
] as const;

function VolumeControl() {
  const { volume, muted } = useMusicVolume();
  const level = muted ? 0 : volume;
  return <span className="flex items-center" data-testid="music-bar-volume">
    <Button type="button" variant="ghost" size="icon" aria-label={muted ? i18n._({ id: "Unmute", message: "Unmute" }) : i18n._({ id: "Mute", message: "Mute" })} aria-pressed={muted} onClick={() => musicPlayer.toggleMute()}>{icon(level === 0 ? "volume-x" : level < 0.5 ? "volume-1" : "volume-2")}</Button>
    <span className="w-20 max-xl:hidden"><Slider aria-label={i18n._({ id: "Volume", message: "Volume" })} min={0} max={100} step={1} value={[Math.round(level * 100)]} onValueChange={(value) => { const next = Array.isArray(value) ? value[0] : value; if (typeof next === "number") musicPlayer.setVolume(next / 100); }} /></span>
  </span>;
}

const EQ_NAMES: Record<keyof typeof EQ_PRESETS, string> = {
  flat: i18n._({ id: "Flat", message: "Flat" }), bass: i18n._({ id: "Bass boost", message: "Bass boost" }),
  treble: i18n._({ id: "Treble boost", message: "Treble boost" }), vocal: i18n._({ id: "Vocal", message: "Vocal" }),
  loud: i18n._({ id: "Loud", message: "Loud" }), acoustic: i18n._({ id: "Acoustic", message: "Acoustic" }),
  dance: i18n._({ id: "Dance", message: "Dance" }), jazz: i18n._({ id: "Jazz", message: "Jazz" }), rock: i18n._({ id: "Rock", message: "Rock" }),
};

/** Elapsed time, the waveform and the length. Its own component so the frame clock re-draws only this. */
function SeekRow({ track, wide }: { track: Track; wide: string }) {
  const { time, duration } = useMusicClock();
  const peaks = usePeaks(track);
  const label = i18n._({ id: "Seek", message: "Seek" });
  return <span className="flex items-center gap-2 pe-2 text-supporting tabular-nums text-muted-foreground" data-testid="music-bar-time">
    <span>{clock(time)}</span>
    <span className={wide}>{peaks
      ? <WaveformSeek peaks={peaks} time={time} duration={duration} onSeek={(seconds) => musicPlayer.seek(seconds)} label={label} />
      : <Slider aria-label={label} min={0} max={Math.max(duration, 1)} step={1} value={[Math.min(time, Math.max(duration, 1))]} disabled={duration <= 0} onValueChange={(value) => { const next = Array.isArray(value) ? value[0] : value; if (typeof next === "number") musicPlayer.seek(next); }} />}</span>
    <span>{clock(duration)}</span>
  </span>;
}

/** The 2 px progress line on the bar's bottom edge below lg (the kit's own hairline is 1 px). Its own component so the frame clock re-draws only this. */
function ProgressLine() {
  const { time, duration } = useMusicClock();
  const pct = duration > 0 ? Math.min(100, Math.max(0, (time / duration) * 100)) : 0;
  return <div aria-hidden="true" data-testid="music-bar-progress" className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-border lg:hidden"><div className="h-full bg-primary" style={{ width: `${pct}%` }} /></div>;
}

/** The one fixed bar frame for the pending bar and the player bar. While the shell's right pane carries Queue or Recent the bar stops short of it,
 * and while it shows it publishes its own height as `--music-bar-h` on the page root (U4 and the page content read it to clear the bar). */
function BarShell({ insetForPane, children }: { insetForPane: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty("--music-bar-h", `${Math.max(0, Math.round(window.innerHeight - node.getBoundingClientRect().top))}px`);
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); root.style.removeProperty("--music-bar-h"); };
  }, []);
  // 22rem is the right pane's width (`w-[22rem]` in shell/right-pane.tsx:57); the pane exposes no CSS variable for it yet.
  return <div ref={ref} data-slot="global-mini-player" data-testid="music-player-bar" {...(insetForPane ? { style: { insetInlineEnd: "22rem" } } : {})} className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-2 pb-2 md:start-14 md:ps-4 md:pe-4 md:pb-4 print:hidden">
    <div className="pointer-events-auto surface-float relative overflow-hidden">{children}</div>
  </div>;
}

export function MusicPlayerBar() {
  const location = useLocation();
  const session = useAudioSession();
  const dock = useMediaDock();
  const { push } = useToast();
  const navigate = useNavigate();
  const phone = useIsPhoneLayout();
  const snap = useMusicPlayer();
  const dj = useMusicDj(snap.track && !snap.track.preparedVoiceover ? { id: snap.track.key, appId: "audio", stationId: snap.track.stationId, stationName: snap.track.stationName } : null);
  const preparedNext = useRef("");
  const musicRate = useMusicRate();
  const mode = usePlayMode();
  const [eqSettings, setEqSettings] = useState<EqSettings>(() => loadEqSettings());
  const [eqOpen, setEqOpen] = useState(false);
  const eqSupported = playerAudioAvailable();
  useEffect(() => { applyEqSettings(eqSettings, snap.track?.loudnessLufs); saveEqSettings(eqSettings); }, [eqSettings, snap.track?.loudnessLufs]);
  const [expanded, setExpanded] = useState(false);
  const [lookedUpLyrics, setLookedUpLyrics] = useState<{ id: string; text: string; timed?: Array<{ t: number; line: string }> } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const pane = useMusicPane();
  const [drawer, setDrawer] = useState<MusicPaneTab | null>(null);
  // The spectrum behind the bar: the analyser is made lazily on the one player element, and read only while a song plays and the page shows.
  const getAnalyser = useMediaAnalyser(musicPlayer.element(), true);
  const spectrum = useMemo(() => createSpectrum({ analyser: getAnalyser, playing: () => musicPlayer.get().playing }), [getAnalyser]);
  const held = dock.current;
  const track = snap.track;
  const nextTrack = snap.index >= 0 ? snap.queue[snap.index + 1] : undefined;
  // Skip ranges are asked for once a YouTube Music song is really playing, never for a queued or prepared one.
  const [started, setStarted] = useState("");
  useEffect(() => { if (snap.playing && track) setStarted(track.key); }, [snap.playing, track?.key]);
  useEffect(() => {
    const videoId = track && started === track.key && track.mediaId?.startsWith("ytm:") ? track.mediaId.slice(4) : "";
    if (!videoId) return;
    const completed = new Set<number>();
    let stopped = false;
    let detach = () => {};
    void request<SkipRange[]>(`/api/plugins/audio/youtube-music/skips/${encodeURIComponent(videoId)}`).then((ranges) => {
      if (stopped || !Array.isArray(ranges) || !ranges.length) return;
      const element = musicPlayer.element();
      const check = () => { const target = skipAtTime(element.currentTime, ranges, completed); if (target !== null) element.currentTime = target; };
      element.addEventListener("timeupdate", check);
      detach = () => element.removeEventListener("timeupdate", check);
      // The lookup resolves after playback can already have entered a segment.
      check();
    }).catch(() => undefined);
    return () => { stopped = true; detach(); };
  }, [started, track?.key, track?.mediaId]);
  // Only a song that will be streamed is prepared; an offline copy needs nothing.
  const nextVideoId = nextTrack?.mediaId?.startsWith("ytm:") && nextTrack.url.includes("/youtube-music/stream/") ? nextTrack.mediaId.slice(4) : null;
  useEffect(() => {
    if (!snap.playing || !nextVideoId || !track) return;
    const key = `${track.key}:${nextTrack?.key}`;
    if (preparedNext.current === key) return;
    preparedNext.current = key;
    void request(`/api/plugins/audio/youtube-music/prepare/${encodeURIComponent(nextVideoId)}`, { method: "POST" }).catch(() => undefined);
  }, [nextVideoId, nextTrack?.key, snap.playing, track?.key]);
  const cover = useTrackArtwork(track);
  const { liked, toggle: toggleLike } = useLike(track);
  const likeLabel = liked ? i18n._({ id: "Unlike", message: "Unlike" }) : i18n._({ id: "Like", message: "Like" });

  // The bar starts the shell's audio session for this player, and clears the media dock when a song starts (one player at a time).
  useEffect(() => { musicPlayer.bind(session, () => dock.clear()); return () => musicPlayer.bind(null); }, [session, dock]);
  // Something else started while a song sat paused: the bar gives way to it.
  const heldStarted = !!held?.started;
  useEffect(() => { if (heldStarted && !musicPlayer.get().playing) musicPlayer.stop(); }, [heldStarted]);
  useEffect(() => { if (!track) setExpanded(false); }, [track]);
  // Closing the player closes its queue drawer too; the shell pane keeps its own state.
  useEffect(() => { if (!track) setDrawer(null); }, [track]);
  const pressQueue = () => {
    if (pane.hosted && !phone) { musicPane.request(QUEUE_TAB); return; }
    setDrawer((open) => (open ? null : QUEUE_TAB));
  };
  const insetForPane = pane.hosted && pane.tab !== null;
  const vizOn = useVisualizerEnabled();
  const queueOpen = drawer !== null || (pane.hosted && !phone && pane.tab !== null);
  useEffect(() => {
    if (snap.notice) push(i18n._({ id: "This song could not be played. Check the file and try again.", message: "This song could not be played. Check the file and try again." }));
  }, [snap.notice, push]);

  const askNext = () => { if (musicPlayer.canNext()) musicPlayer.next(); else push(LAST_SONG_LINE()); };
  const shortcutsActions = useRef<MusicShortcutActions>({ next: askNext, previous: () => musicPlayer.previous(), like: () => {}, shuffle: () => {}, repeat: () => {}, equalizer: () => {}, shortcuts: () => {} }).current;
  shortcutsActions.next = askNext;
  shortcutsActions.previous = () => musicPlayer.previous();
  shortcutsActions.like = () => { if (track?.mediaId) void toggleLike().then((kept) => { if (!kept) push(i18n._({ id: "That could not be saved. Try again.", message: "That could not be saved. Try again." })); }); };
  shortcutsActions.shuffle = () => setPlayMode({ shuffle: !getPlayMode().shuffle });
  shortcutsActions.repeat = () => setPlayMode({ repeat: nextRepeat(getPlayMode().repeat) });
  shortcutsActions.equalizer = () => setEqOpen(true);
  shortcutsActions.shortcuts = () => setShortcutsOpen(true);
  useMusicKeys(location.pathname.startsWith("/apps/audio"), shortcutsActions);
  const queueTabs = musicPaneTabs();
  const queueLabel = i18n._({ id: "Queue", message: "Queue" });

  const shortcutsDialog = <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
    <DialogContent size="sm" aria-label={i18n._({ id: "Music keyboard shortcuts", message: "Music keyboard shortcuts" })}>
      <DialogHeader><DialogTitle>{i18n._({ id: "Keyboard shortcuts", message: "Keyboard shortcuts" })}</DialogTitle><DialogDescription>{i18n._({ id: "Use these keys while Music is active and focus is outside a text field.", message: "Use these keys while Music is active and focus is outside a text field." })}</DialogDescription></DialogHeader>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3">
        {SHORTCUTS.map(([keys, action]) => <div key={keys} className="col-span-2 grid grid-cols-subgrid items-center">
          <dt><kbd>{keys}</kbd></dt><dd className="text-supporting text-muted-foreground">{action}</dd>
        </div>)}
      </dl>
    </DialogContent>
  </Dialog>;
  // A10: while a clicked song loads, the pressed song's pending bar takes the bar's place (with or without a track already playing).
  if (snap.pending) return (
    <>
      {shortcutsDialog}
      <BarShell insetForPane={insetForPane}><MusicPendingBar pending={snap.pending} /></BarShell>
    </>
  );
  if (!track) return shortcutsDialog;
  const eqReason = i18n._({ id: "This browser cannot run the Equalizer because Web Audio is unavailable. Use a browser with Web Audio support.", message: "This browser cannot run the Equalizer because Web Audio is unavailable. Use a browser with Web Audio support." });
  const equalizer = <Popover open={eqOpen} onOpenChange={setEqOpen}>
    <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={i18n._({ id: "Equalizer", message: "Equalizer" })} title={eqSupported ? i18n._({ id: "Equalizer", message: "Equalizer" }) : eqReason} disabled={!eqSupported}>{icon("sliders-horizontal")}</Button></PopoverTrigger>
    <PopoverContent align="end" width="auto" aria-label={i18n._({ id: "Equalizer settings", message: "Equalizer settings" })}>
      <div className="flex max-h-[calc(var(--radix-popover-content-available-height,100dvh)-2rem)] w-80 max-w-[calc(100vw-4rem)] flex-col gap-3 overflow-y-auto">
        <Equalizer
          bandsHz={EQ_FREQUENCIES}
          gains={eqSettings.gains}
          onChange={(gains) => setEqSettings((current) => ({ ...current, preset: "flat", gains: boundedBandGains(gains) }))}
          preampDb={eqSettings.preampDb}
          onPreampChange={(preampDb) => setEqSettings((current) => ({ ...current, preset: "flat", preampDb }))}
          orientation="horizontal"
          showCurve={false}
          label={i18n._({ id: "Equalizer", message: "Equalizer" })}
          presets={<Select value={eqSettings.preset} onValueChange={(value) => { const preset = value as keyof typeof EQ_PRESETS; setEqSettings({ preset, gains: [...EQ_PRESETS[preset]], preampDb: eqSettings.preampDb }); }}>
            <SelectTrigger aria-label={i18n._({ id: "Equalizer preset", message: "Equalizer preset" })}><SelectValue /></SelectTrigger>
            <SelectContent>{Object.keys(EQ_PRESETS).map((preset) => <SelectItem key={preset} value={preset}>{EQ_NAMES[preset as keyof typeof EQ_PRESETS]}</SelectItem>)}</SelectContent>
          </Select>}
        />
      </div>
    </PopoverContent>
  </Popover>;
  const poster = cover ?? undefined;
  const onlineLyrics = lookedUpLyrics?.id === track.mediaId ? lookedUpLyrics : null;
  const lyrics = onlineLyrics?.timed?.length ? { lines: onlineLyrics.timed } : onlineLyrics?.text ? { text: onlineLyrics.text } : track.timed?.length ? { lines: track.timed } : track.lyrics?.trim() && track.lyrics.trim() !== "[Instrumental]" ? { text: track.lyrics } : undefined;
  const common = {
    media: musicPlayer.element(), src: track.url, kind: "audio" as const, title: track.title, mediaSession: false,
    ...(track.preparedVoiceover ? { voiceover: track.preparedVoiceover } : dj?.id === track.key ? { voiceover: dj.voiceover } : {}),
    ...(track.subtitle ? { subtitle: track.subtitle } : {}), ...(poster ? { poster } : {}),
    onNext: askNext,
  };
  // A phone bar has no Previous (swipe-right for previous becomes a no-op there); the kit draws Previous only when onPrevious is set.
  const barCommon = { ...common, ...(phone && !expanded ? {} : { onPrevious: () => musicPlayer.previous() }) };
  const likeSlot = track.mediaId ? { liked, onLike: () => { void toggleLike().then((kept) => { if (!kept) push(i18n._({ id: "That could not be saved. Try again.", message: "That could not be saved. Try again." })); }); } } : {};
  const onlineVideoId = track.mediaId?.startsWith("ytm:") ? track.mediaId.slice(4) : null;
  const startRadio = async () => {
    if (!onlineVideoId) return;
    try {
      const page = await request<{ items: Array<Record<string, unknown>>; continuation?: string }>("/api/plugins/audio/youtube-music/search", { method: "POST", body: JSON.stringify({ radio: true, video_id: onlineVideoId }) });
      const tracks = youtubeMusicTracks(page.items ?? []).filter((row) => row.key !== track.key);
      if (!tracks.length) { push(i18n._({ id: "This station has no songs right now. Choose another song and try again.", message: "This station has no songs right now. Choose another song and try again." })); return; }
      // The song playing carries on; the station follows it in place of what was queued.
      musicPlayer.clearQueue("all");
      for (const row of tracks) musicPlayer.addToQueue(row);
      youtubeRadio.active = page.continuation ? { seed: onlineVideoId, continuation: page.continuation, busy: false } : null;
    } catch { push(i18n._({ id: "Radio could not be started. Try again.", message: "Radio could not be started. Try again." })); }
  };
  const lookupOnlineLyrics = async () => {
    if (!onlineVideoId || !track.mediaId) return;
    try {
      const result = await request<{ lookup: string; lyrics?: string; timed_lyrics?: Array<{ t: number; line: string }> }>("/api/plugins/audio/actions/lyrics", { method: "POST", body: JSON.stringify({ media_id: track.mediaId }) });
      if (result.lyrics) setLookedUpLyrics({ id: track.mediaId, text: result.lyrics, ...(result.timed_lyrics ? { timed: result.timed_lyrics } : {}) });
      else push(i18n._({ id: "Lyrics were not found for this song.", message: "Lyrics were not found for this song." }));
    } catch { push(i18n._({ id: "Lyrics could not be looked up. Try again.", message: "Lyrics could not be looked up. Try again." })); }
  };
  // The same song as a video, from the same second; the sound stops so the two never play over each other.
  const watchVideo = () => {
    if (!onlineVideoId) return;
    const at = Math.floor(musicPlayer.element().currentTime);
    if (musicPlayer.get().playing) musicPlayer.playPause();
    setExpanded(false);
    navigate(`/apps/video/youtube-watch?id=${encodeURIComponent(onlineVideoId)}&t=${at}&from=music`);
  };
  const videoButton = onlineVideoId ? <Button type="button" variant="ghost" size="icon" data-testid="music-bar-video" aria-label={i18n._({ id: "Watch video", message: "Watch video" })} title={i18n._({ id: "Watch video", message: "Watch video" })} onClick={watchVideo}>{icon("tv")}</Button> : null;
  const radioButton = onlineVideoId ? <Button type="button" variant="ghost" size="icon" data-testid="music-bar-radio" aria-label={i18n._({ id: "Start radio", message: "Start radio" })} title={i18n._({ id: "Start radio", message: "Start radio" })} onClick={() => { void startRadio(); }}>{icon("radio")}</Button> : null;
  const lyricsButton = onlineVideoId && !lyrics ? <Button type="button" variant="ghost" size="icon" data-testid="music-bar-lookup-lyrics" aria-label={i18n._({ id: "Look up lyrics", message: "Look up lyrics" })} title={i18n._({ id: "Look up lyrics", message: "Look up lyrics" })} onClick={() => { void lookupOnlineLyrics(); }}>{icon("mic")}</Button> : null;
  const seekBack = onlineVideoId ? <Button type="button" variant="ghost" size="sm" data-testid="music-bar-back-15" aria-label={i18n._({ id: "Back 15 seconds", message: "Back 15 seconds" })} title={i18n._({ id: "Back 15 seconds", message: "Back 15 seconds" })} onClick={() => musicPlayer.seekBy(-15)}>{icon("rotate-ccw")}<span aria-hidden className="tabular-nums">15</span></Button> : null;
  const seekForward = onlineVideoId ? <Button type="button" variant="ghost" size="sm" data-testid="music-bar-forward-30" aria-label={i18n._({ id: "Forward 30 seconds", message: "Forward 30 seconds" })} title={i18n._({ id: "Forward 30 seconds", message: "Forward 30 seconds" })} onClick={() => musicPlayer.seekBy(30)}>{icon("rotate-cw")}<span aria-hidden className="tabular-nums">30</span></Button> : null;
  const shortcutsLabel = i18n._({ id: "Shortcuts", message: "Shortcuts" });
  const shortcutsButton = () => <Button type="button" variant="ghost" size="icon" data-testid="music-bar-shortcuts" aria-label={shortcutsLabel} title={shortcutsLabel} onClick={() => setShortcutsOpen(true)}>{icon("keyboard")}</Button>;
  const body = (
    <Player key={`${track.key}-${expanded ? "full" : "bar"}`} {...barCommon} layout={expanded ? "audio" : "mini"}
      {...(expanded
        ? { hideVolume: true, shuffle: mode.shuffle, repeat: mode.repeat, onShuffle: () => setPlayMode({ shuffle: !getPlayMode().shuffle }), onRepeat: () => setPlayMode({ repeat: nextRepeat(getPlayMode().repeat) }), lyricsBlur: true, artSpring: true, ...(vizOn ? { spectrum: { levels: spectrum.levels } } : {}), ...(lyrics ? { lyrics } : {}),
          ...likeSlot, onQueue: () => { setExpanded(false); pressQueue(); }, rate: musicRate, onRateChange: musicPlayer.setRate,
          ...(phone ? { size: "full" as const, rateVariant: "chips" as const, onClose: () => setExpanded(false) } : { audioLayout: "container" as const }),
          actionsSlot: <>{seekBack}{seekForward}{videoButton}{radioButton}{lyricsButton}{equalizer}<VisualizerMenu /><SleepMenu /><VolumeControl />{downloadButton(track)}{shortcutsButton()}{studioButton(track)}</> }
        : { placement: "dock" as const, onClose: () => musicPlayer.stop(), onExpand: () => setExpanded(true), swipeUpToExpand: true, swipeToSkip: true,
          spectrum: { levels: spectrum.levels },
          actionsSlot: <>
            {seekBack}{seekForward}{radioButton}{lyricsButton}
            {track.mediaId ? <Button type="button" variant="ghost" size="icon" data-testid="music-bar-like" aria-label={likeLabel} title={likeLabel} aria-pressed={liked}
              onClick={() => { void toggleLike().then((kept) => { if (!kept) push(i18n._({ id: "That could not be saved. Try again.", message: "That could not be saved. Try again." })); }); }}>{icon("heart", liked ? "fill-primary text-primary" : undefined)}</Button> : null}
            <span className="hidden lg:contents">
              <SeekRow track={track} wide="w-24 lg:w-48 xl:w-72" />
              <PlayModeButtons />
              {lyrics ? <Button type="button" variant="ghost" size="icon" data-testid="music-bar-lyrics" aria-label={i18n._({ id: "Lyrics", message: "Lyrics" })} title={i18n._({ id: "Lyrics", message: "Lyrics" })} onClick={() => setExpanded(true)}>{icon("mic")}</Button> : null}
              <Button type="button" variant="ghost" size="icon" aria-label={queueLabel} title={queueLabel} aria-pressed={queueOpen} className={queueOpen ? "text-primary" : undefined} data-testid="music-bar-queue" onClick={pressQueue}>{icon("list-music")}</Button>
              <VolumeControl />
              {insetForPane ? null : <>
                <span className="max-lg:hidden">{speedControl(musicRate)}</span>
                <span className="max-lg:hidden">{downloadButton(track)}</span>
                <span className="max-xl:hidden">{shortcutsButton()}</span>
                {studioButton(track)}
              </>}
            </span>
          </> })} />
  );
  const follow = expanded && track.timed?.length ? <LyricsFollow track={track}>{(resume) => <Button type="button" variant="secondary" size="sm" data-testid="music-lyrics-follow" onClick={resume}>{i18n._({ id: "Back to current line", message: "Back to current line" })}</Button>}</LyricsFollow> : null;
  const title = i18n._({ id: "Now playing", message: "Now playing" });
  const lead = i18n._({ id: "The song, its words and the player controls.", message: "The song, its words and the player controls." });
  // Watching this song's video: the song bar steps aside for one way back, which carries the video's second to the sound.
  const query = new URLSearchParams(location.search);
  if (onlineVideoId && location.pathname === "/apps/video/youtube-watch" && query.get("from") === "music" && query.get("id") === onlineVideoId) {
    const backToAudio = () => {
      const video = document.querySelector("video");
      const at = video?.currentTime || Number(query.get("t")) || 0;
      video?.pause();
      musicPlayer.element().currentTime = at;
      if (!musicPlayer.get().playing) musicPlayer.playPause();
      navigate(-1);
    };
    return (
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-end p-4 max-sm:pb-24 print:hidden">
        <Button type="button" variant="secondary" className="pointer-events-auto" onClick={backToAudio}>{i18n._({ id: "Back to audio", message: "Back to audio" })}</Button>
      </div>
    );
  }

  return (
    <>
      {expanded ? null : <BarShell insetForPane={insetForPane}>{body}<ProgressLine /></BarShell>}
      <Drawer open={drawer !== null} onOpenChange={(open) => { if (!open) setDrawer(null); }}>
        <DrawerContent data-testid="music-queue-drawer">
          <DrawerHeader><DrawerTitle>{say("Queue")}</DrawerTitle><DrawerDescription className="sr-only">{say("The songs coming up, and the songs you played lately.")}</DrawerDescription></DrawerHeader>
          <Tabs value={drawer ?? QUEUE_TAB} onValueChange={(value) => { if (isMusicTab(value)) setDrawer(value as MusicPaneTab); }}>
            <TabsList>{queueTabs.map((one) => <TabsTrigger key={one.id} value={one.id}>{one.label}</TabsTrigger>)}</TabsList>
            {queueTabs.map((one) => <TabsContent key={one.id} value={one.id}><div className="max-h-[60vh] overflow-y-auto">{one.content}</div></TabsContent>)}
          </Tabs>
        </DrawerContent>
      </Drawer>
      {expanded && phone ? <div className="dark" data-testid="music-player-expanded" data-music-expanded>{body}{follow}</div> : null}
      {expanded && !phone ? <Dialog open onOpenChange={(open) => { if (!open) setExpanded(false); }}>
        <DialogContent size="xl" scroll="viewport" data-testid="music-player-expanded" data-music-expanded>
          <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className="sr-only">{lead}</DialogDescription></DialogHeader>
          {body}{follow}
        </DialogContent>
      </Dialog> : null}
      {shortcutsDialog}
    </>
  );
}
