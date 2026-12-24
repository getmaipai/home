import { i18n } from "@lingui/core";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { CharacterTile } from "@maipai/ui/src/primitives/CharacterTile";
import { DialogSection } from "@maipai/ui/src/ui/dialog";
import { Progress } from "@maipai/ui/src/primitives/Progress";
import { StackedAlphaVideo } from "@maipai/ui/src/elements/stacked-alpha-video";
import { CompanionPackPlayer, type CompanionPackData } from "@maipai/ui/src/elements/companion-pack";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, ApiError, request, type CompanionPackJob, type CompanionPackStageName, type CompanionPackStartBody } from "@/lib/api";
import { useMakingAvailability } from "@/apps/chat/useMakingAvailability";
import { flowErrorText } from "@/shell/pages/companionFlow/errors";
import { usePackSpeech } from "@/shell/companionPack";
import { TALKING_SAMPLE_LINE } from "@maipai/home-backend/src/lib/companionRig/talkingSampleLine";
import { PhotoSubjectAsk } from "@/shell/pages/companionFlow/PhotoSubjectAsk";
import { PackStageChips, type PackView } from "@/shell/pages/companionFlow/PackStageChips";
import { MarkFaceBoxes, boxOfPoints, type FaceBox, type FaceMarks } from "@/shell/pages/companionFlow/MarkFaceBoxes";
import { packHasMouthShapes, packSampleLine, speakPackSample, type SampleHandle } from "@/lib/packSample";

const stageWord = (name: string | null): string => {
  switch (name as CompanionPackStageName | null) {
    case "instant": return i18n._({ id: "Making a quick preview", message: "Making a quick preview" });
    case "talking": return i18n._({ id: "Making it talk...", message: "Making it talk..." });
    case "source": return i18n._({ id: "Making the picture", message: "Making the picture" });
    case "clips": return i18n._({ id: "Making the clips", message: "Making the clips" });
    case "track": return i18n._({ id: "Tracking the head", message: "Tracking the head" });
    case "shapes": return i18n._({ id: "Making the mouth shapes", message: "Making the mouth shapes" });
    case "emotion": return i18n._({ id: "Making the expressions", message: "Making the expressions" });
    case "assemble": return i18n._({ id: "Putting it together", message: "Putting it together" });
    case "validate": return i18n._({ id: "Checking it", message: "Checking it" });
    case "install": return i18n._({ id: "Installing", message: "Installing" });
    default: return i18n._({ id: "Getting started", message: "Getting started" });
  }
};
/** The final preview: the idle loop, and when the pack has mouth shapes a Hear it button that speaks one fixed line in the companion's own voice
 * through the ordinary reply voice, so the mouth follows the same cues the chat uses. It sits inside the approval the pack maker already gates. */
function PackPreview({ companionId, pack, baseUrl, showHear = true, clipUrl = null, onBeforeSwap }: { companionId: string; pack: CompanionPackData; baseUrl: string; showHear?: boolean; /** The installed talking clip of a photo of a person (a photo of a person speaks with the lip-synced clip, not mouth shapes): Hear it plays it, with the line it was made from, after a click. */ clipUrl?: string | null; /** Called at the start of Hear it, before the player is swapped, so the caller can hold the box height. */ onBeforeSwap?: () => void }) {
  const shapes = packHasMouthShapes(pack);
  const clip = clipUrl;
  const companion = useQuery({ queryKey: ["companions", companionId, "pack-sample-voice"], queryFn: () => api.companion(companionId), enabled: shapes || clip !== null, retry: false, staleTime: 60_000 });
  const [speaking, setSpeaking] = useState(false);
  const handle = useRef<SampleHandle | null>(null);
  const speech = usePackSpeech(shapes);
  useEffect(() => () => { handle.current?.stop(); handle.current = null; }, []);
  const [clipRun, setClipRun] = useState(0), [clipPlaying, setClipPlaying] = useState(false);
  const hear = () => {
    handle.current?.stop();
    onBeforeSwap?.();
    if (clip) { setClipRun((n) => n + 1); setClipPlaying(true); handle.current = speakPackSample(TALKING_SAMPLE_LINE, companion.data?.voice_value || undefined, () => undefined); return; }
    setSpeaking(true);
    const voice = companion.data?.voice_value;
    handle.current = speakPackSample(packSampleLine(), voice ? voice : undefined, () => setSpeaking(false));
  };
  const hearButton = clip !== null || (shapes && showHear);
  return (
    <>
      {clip && clipPlaying
        ? <StackedAlphaVideo key={clipRun} src={clip} loop={false} onEnded={() => setClipPlaying(false)} onError={() => setClipPlaying(false)} label={i18n._({ id: "The talking clip", message: "The talking clip" })} />
        : <CompanionPackPlayer pack={pack} baseUrl={baseUrl} state={speaking ? "speak" : "idle"} tier="auto" {...(speaking && speech ? { speech } : {})} />}
      {clip ? <div><Button variant="outline" shape="pill" disabled={clipPlaying || companion.isPending} onClick={hear}>{i18n._({ id: "Hear it", message: "Hear it" })}</Button></div> : null}
      {shapes && showHear && !clip ? <div><Button variant="outline" shape="pill" disabled={speaking || companion.isPending} onClick={hear}>{i18n._({ id: "Hear it", message: "Hear it" })}</Button></div> : null}
      {hearButton ? <p className="text-body text-muted-foreground">{i18n._({ id: "Press Hear it to see its mouth follow a spoken line.", message: "Press Hear it to see its mouth follow a spoken line." })}</p> : null}
    </>
  );
}
/** The preview and its Hear it button in one box that keeps its painted height from the first press, so swapping the player for the clip (or back) never moves the page. */
function PreviewBox(props: Parameters<typeof PackPreview>[0]) {
  const box = useRef<HTMLDivElement>(null);
  const [lockedHeight, setLockedHeight] = useState<number | null>(null);
  const lock = () => { const h = box.current?.offsetHeight ?? 0; if (h > 0) setLockedHeight((prev) => Math.max(prev ?? 0, h)); };
  return <div ref={box} data-testid="pack-preview-box" className="flex flex-col gap-2" {...(lockedHeight !== null ? { style: { minHeight: `${lockedHeight}px` } } : {})}><PackPreview {...props} onBeforeSwap={lock} /></div>;
}
/** The quick preview's progress line from the measured time: seconds left, then "nearly done" once the estimate has run out (never a count below zero). */
export function previewLine(job: Pick<CompanionPackJob, "remaining_seconds">): string {
  const seconds = Math.max(0, Math.round(job.remaining_seconds ?? 0));
  return seconds > 0
    ? i18n._({ id: "Making a quick preview, about {seconds, plural, one {# second} other {# seconds}} left", message: "Making a quick preview, about {seconds, plural, one {# second} other {# seconds}} left", values: { seconds } })
    : i18n._({ id: "Making a quick preview, nearly done", message: "Making a quick preview, nearly done" });
}
/** How far the quick preview is, from the measured time (it never shows 100 until the job is done). */
export function previewPercent(job: Pick<CompanionPackJob, "remaining_seconds" | "estimate_seconds">): number {
  const total = job.estimate_seconds ?? 0;
  return total > 0 ? Math.min(95, Math.max(0, Math.round((1 - (job.remaining_seconds ?? total) / total) * 100))) : 0;
}
const clipWord = (state: string) => state[0]!.toUpperCase() + state.slice(1);
const packKey = (id: string) => ["companions", id, "pack-job"] as const;

/** How often the running job is read: every 400 ms until the idle loop is installed (the person is waiting for it to play, one small read of the job record), then the later stages are not urgent. False: not running, no polling. */
export function packPollMs(job: Pick<CompanionPackJob, "status" | "mode" | "instant_installed"> & { preview?: { installed?: boolean } | null } | null): number | false {
  if (job?.status !== "running") return false;
  if (job.preview?.installed !== true && job.instant_installed !== true) return 400;
  return job.mode === "preview" ? 1000 : 2000;
}

/** How far a job is: finished stages out of all of them. Home sends no percent, so this counts the steps. */
export function packPercent(job: CompanionPackJob): number {
  const total = job.stages.length || 8;
  return Math.round((job.stages.filter((s) => s.status === "done").length / total) * 100);
}

/** What the marking screen shows: the picture's size when known, the boxes to start from, and why the finder could not be sure (absent when the person asked to adjust). */
interface MarkingStart { size: { width: number; height: number } | null; mouth: FaceBox; left: FaceBox; right: FaceBox; noMouth: boolean; reason: string | null; fromFinder: boolean }
const marksBody = (m: FaceMarks): Pick<CompanionPackStartBody, "shapes" | "treat_as" | "box" | "eyes" | "no_mouth"> => ({ shapes: "stylised", treat_as: "stylised", ...(m.box ? { box: m.box } : {}), eyes: m.eyes, ...(m.no_mouth ? { no_mouth: true } : {}) });

/** The Talking character section of the Animate screen: make a talking pack from the approved look, with the owner's two checks along the way. */
export function PackSection({ companionId, stillId, reasonId, autoStart = false, hasOwnPicture = false }: { companionId: string; stillId: string | null; reasonId?: string; autoStart?: boolean; hasOwnPicture?: boolean }) {
  const client = useQueryClient();
  const pictures = useMakingAvailability("image"), clips = useMakingAvailability("video");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const [marking, setMarking] = useState<MarkingStart | null>(null);
  const [finding, setFinding] = useState(false);
  const query = useQuery<CompanionPackJob | null>({
    queryKey: packKey(companionId), retry: false, staleTime: 0, refetchOnMount: "always",
    queryFn: async () => { try { return await api.companionPackJob(companionId); } catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; } },
    refetchInterval: (q) => packPollMs(q.state.data ?? null),
  });
  const job = query.data ?? null;
  const quickDone = job?.status === "done" && job.mode === "preview";
  // COMP-23: the installed pack is playable as soon as the idle stage finishes, while the later stages still work.
  const chips = job?.progress ?? [];
  const installedNow = job?.preview?.installed === true && (job.mode === "preview" || job.instant_installed === true);
  const previewUrl = (job?.status === "waiting_approval" && job.waiting_for === "C") || quickDone || installedNow ? job?.preview?.pack_json_url ?? null : null;
  const [view, setView] = useState<PackView>("idle");
  const manifest = useQuery({ queryKey: ["pack-preview", previewUrl, quickDone || installedNow ? job?.job : null, chips.map((c) => c.state).join(",")], queryFn: () => request<Record<string, unknown>>(previewUrl!), enabled: previewUrl !== null, retry: false });
  const apply = (next: CompanionPackJob) => client.setQueryData(packKey(companionId), next);
  const act = async (run: () => Promise<CompanionPackJob>) => {
    setError(""); setBusy(true);
    try { apply(await run()); } catch (e) { setError(flowErrorText(e)); } finally { setBusy(false); }
  };
  const reason = pictures.reason ?? clips.reason;
  const blocked = pictures.disabled || clips.disabled;
  const make = (restart: boolean) => { if (stillId) void act(() => api.startCompanionPackJob(companionId, { still_id: stillId, restart })); };
  // The quick preview: made by code in seconds, no model, so it needs neither the picture nor the video engine.
  const startPreview = (restart: boolean, extra: Partial<CompanionPackStartBody> = {}) => { if (stillId) void act(() => api.startCompanionPackJob(companionId, { still_id: stillId, restart, mode: "preview", ...extra })); };
  // Finding the mouth and eyes comes first (seconds, one picture-reader call at most). A face it places for certain starts the preview with those boxes; one it cannot place opens the marking screen
  // with its best guess; a photo of a person, or a lookup that fails, starts the preview as before (the job finds the face itself).
  const find = async (restart: boolean) => {
    if (!stillId) return;
    setError(""); setBusy(true); setFinding(true);
    let answer: Awaited<ReturnType<typeof api.findCompanionPackInputs>> | null = null;
    try { answer = await api.findCompanionPackInputs(companionId, stillId); } catch { answer = null; }
    setFinding(false); setBusy(false);
    if (answer?.status === "needs_marking" && answer.mouth && answer.eyes) {
      setMarking({ size: answer.width && answer.height ? { width: answer.width, height: answer.height } : null, mouth: answer.mouth, left: answer.eyes.left, right: answer.eyes.right, noMouth: false, reason: answer.reason, fromFinder: true });
    } else if (answer?.status === "found" && answer.mouth && answer.eyes) {
      const round = (b: FaceBox): number[][] => Array.from({ length: 12 }, (_, i) => [Math.round(b.x + b.w / 2 + (b.w / 2) * Math.cos((i / 12) * Math.PI * 2)), Math.round(b.y + b.h / 2 + (b.h / 2) * Math.sin((i / 12) * Math.PI * 2))]);
      startPreview(restart, { shapes: "stylised", treat_as: "stylised", box: [Math.round(answer.mouth.x), Math.round(answer.mouth.y), Math.round(answer.mouth.w), Math.round(answer.mouth.h)], eyes: { left: round(answer.eyes.left), right: round(answer.eyes.right) } });
    } else startPreview(restart);
  };
  const preview = (restart: boolean, treatAs?: "photo_human" | "stylised") => { if (!stillId) return; if (treatAs) startPreview(restart, { treat_as: treatAs }); else void find(restart); };
  // "Is this you, or someone who said yes to this?" Recorded for this picture; a yes makes it talk now (the preview runs again as a photo of a person), a no keeps the idle loop and the nod.
  const answerSubject = (yes: boolean) => {
    if (!stillId) return;
    void act(async () => {
      await api.answerCompanionPhotoSubject(companionId, { still_id: stillId, yes });
      if (yes) return api.startCompanionPackJob(companionId, { still_id: stillId, restart: true, mode: "preview", treat_as: "photo_human" });
      return job ? { ...job, photo_subject: "no" as const } : (await api.companionPackJob(companionId));
    });
  };
  // "Adjust": the marking screen again, from where the finder (or the person) put the boxes last time.
  const adjust = () => {
    const eyes = job?.eyes, box = job?.box;
    const w = job?.no_mouth === true;
    if (!eyes?.left?.length || !eyes?.right?.length || (!w && (!box || box.length !== 4))) return;
    const l = boxOfPoints(eyes.left), r = boxOfPoints(eyes.right), spanW = r.x + r.w - l.x;
    const mouth = box && box.length === 4 ? { x: box[0]!, y: box[1]!, w: box[2]!, h: box[3]! } : { x: l.x + spanW * 0.2, y: l.y + l.h + spanW * 0.25, w: spanW * 0.6, h: Math.max(16, spanW * 0.12) }; // no mouth was marked: start below the eyes
    setMarking({ size: null, mouth, left: boxOfPoints(eyes.left), right: boxOfPoints(eyes.right), noMouth: w, reason: null, fromFinder: false });
  };
  const submitMarks = (marks: FaceMarks) => { setMarking(null); startPreview(true, marksBody(marks)); };
  // Skip makes the preview without marks: nothing is looked for again, and the character speaks with the gentle body pulse.
  const skipMarking = () => { const finder = marking?.fromFinder === true; setMarking(null); if (finder) startPreview(false, { shapes: "stylised", treat_as: "stylised", no_mouth: true }); };
  // One button elsewhere (Bring it to life) has already asked for this: start once, only when nothing exists yet and the engines are ready.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoStart || autoStarted.current || !stillId || busy || !query.isFetched || query.isError || job !== null) return;
    autoStarted.current = true; setStarted(true); preview(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, stillId, busy, query.isFetched, query.isError, job]);
  const quickRunning = job?.status === "running" && job.mode === "preview";
  const open = started || marking !== null || (job !== null && job.status !== "cancelled");
  const waiting = job?.status === "waiting_approval" ? job.waiting_for : null;
  const percent = job ? packPercent(job) : 0;
  const problem = error || (job?.status === "failed" ? (job.error ?? i18n._({ id: "The talking character could not be made. Try again.", message: "The talking character could not be made. Try again." })) : "");
  const chipsBlock = chips.length > 0 && job ? <PackStageChips job={job} view={view} onView={setView} onTreat={(next) => preview(true, next)} busy={busy} /> : null;
  // The talking clip of a photo of a person, when Talking is ready: the manifest names its file, the pack base serves it.
  const speakFile = (manifest.data as { states?: { speak?: Array<{ file?: unknown }> } } | undefined)?.states?.speak?.[0]?.file;
  const clipUrl = job?.preview && job.character?.treatment === "photo_human" && typeof speakFile === "string" && chips.some((c) => c.id === "talking" && c.state === "ready" && !c.why) ? `${job.preview.pack_url_base}${speakFile}` : null;
  const playerBlock = job && installedNow && manifest.data ? <PreviewBox companionId={companionId} pack={manifest.data as unknown as CompanionPackData} baseUrl={job.preview!.pack_url_base} showHear={chips.length === 0 || view !== "idle"} clipUrl={clipUrl} /> : null;
  // "Is this you, or someone who said yes?": directly under the preview as soon as a photo of a person is waiting for it (never while a job runs, never for a drawn character).
  const askBlock = job && job.status !== "running" && job.character?.treatment === "photo_human" && chips.some((c) => c.id === "talking" && c.why === "needs_yes")
    ? <PhotoSubjectAsk answer={job.photo_subject ?? null} busy={busy} onAnswer={answerSubject} /> : null;
  // The maker's own "Preview, checking": the code-made loop while the picture check still runs. The server sends the flag only to the person making it, and only until the checks finish; once the idle loop is installed the real player takes over.
  const checking = job?.status === "running" && job.idle_preview === true && !installedNow
    ? <div className="flex flex-col gap-2"><StackedAlphaVideo src={`/api/companions/${encodeURIComponent(companionId)}/pack-job/idle-preview?job=${encodeURIComponent(job.job)}`} loop label={i18n._({ id: "Preview, checking", message: "Preview, checking" })} /><p role="status" className="text-body text-muted-foreground">{i18n._({ id: "Preview, checking", message: "Preview, checking" })}</p></div>
    : null;
  const previewKept = job?.status === "failed" && job.mode !== "preview" && job.instant_installed === true;

  return (
    <>
    <DialogSection title={i18n._({ id: "Talking character", message: "Talking character" })}>
      <p className="text-body text-muted-foreground">{i18n._({ id: "Make a character that moves its mouth and face when it talks. It starts from your approved picture, shown above. Preview makes a quick version in seconds; Make higher quality then replaces it with the full set.", message: "Make a character that moves its mouth and face when it talks. It starts from your approved picture, shown above. Preview makes a quick version in seconds; Make higher quality then replaces it with the full set." })}</p>
      <p className="text-body text-muted-foreground">{i18n._({ id: "A talking character is a headshot: the clips show the head to the upper chest, never hands or the body, and your own wording is not used for these clips.", message: "A talking character is a headshot: the clips show the head to the upper chest, never hands or the body, and your own wording is not used for these clips." })}</p>
      {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
      {marking ? (
        <div className="flex flex-col gap-3">
          {marking.reason ? <p role="status" className="text-body text-muted-foreground">{marking.reason}</p> : null}
          <MarkFaceBoxes src={`/api/companions/${encodeURIComponent(companionId)}/look/${encodeURIComponent(stillId ?? "")}/image`} alt={i18n._({ id: "The approved picture, to mark the mouth and eyes on", message: "The approved picture, to mark the mouth and eyes on" })}
            size={marking.size} mouth={marking.mouth} left={marking.left} right={marking.right} noMouth={marking.noMouth} busy={busy}
            skipLabel={marking.fromFinder ? i18n._({ id: "Skip", message: "Skip" }) : i18n._({ id: "Cancel", message: "Cancel" })} onSubmit={submitMarks} onSkip={skipMarking} />
        </div>
      ) : finding ? (
        <p role="status" className="text-body text-foreground">{i18n._({ id: "Looking for the mouth and eyes...", message: "Looking for the mouth and eyes..." })}</p>
      ) : !open || job === null || job.status === "cancelled" ? (
        <>
          <Button shape="pill" disabled={busy || !stillId} onClick={() => { setStarted(true); preview(false); }}>{i18n._({ id: "Preview", message: "Preview" })}</Button>
          {!stillId && !hasOwnPicture ? <p className="text-body text-muted-foreground">{i18n._({ id: "Approve a picture on the first screen before making a talking character.", message: "Approve a picture on the first screen before making a talking character." })}</p> : null}
        </>
      ) : quickRunning ? (
        <div role="status" className="flex flex-col gap-2">
          {chips.length === 0 || chips[0]?.state === "working" ? <p className="text-body text-foreground">{previewLine(job)}</p> : null}
          {chips.length === 0 || chips[0]?.state === "working" ? <Progress mode="determinate" value={previewPercent(job)} label={i18n._({ id: "Making a quick preview", message: "Making a quick preview" })} /> : null}
          {chipsBlock}
          {checking}
          {playerBlock}
          {askBlock}
          <Button variant="outline" shape="pill" disabled={busy} onClick={() => void act(() => api.cancelCompanionPackJob(companionId))}>{i18n._({ id: "Stop", message: "Stop" })}</Button>
        </div>
      ) : job.status === "running" ? (
        <div role="status" className="flex flex-col gap-2">
          {chipsBlock}
          {playerBlock}
          {askBlock}
          <p className="text-body text-foreground">{`${stageWord(job.stage)}... ${percent}%`}</p>
          <Progress mode="determinate" value={percent} label={stageWord(job.stage)} />
          {job.stages.find((s) => s.status === "waiting")?.reasons[0] ? <p className="text-body text-muted-foreground">{job.stages.find((s) => s.status === "waiting")!.reasons[0]}</p> : null}
          <Button variant="outline" shape="pill" disabled={busy} onClick={() => void act(() => api.cancelCompanionPackJob(companionId))}>{i18n._({ id: "Stop", message: "Stop" })}</Button>
        </div>
      ) : waiting === "B" ? (
        <div className="flex flex-col gap-3">
          <p className="text-body text-foreground">{i18n._({ id: "Here are the short clips it will move with. Do they look right?", message: "Here are the short clips it will move with. Do they look right?" })}</p>
          <div className="grid grid-cols-2 gap-3">
            {(job.clips ?? []).map((clip) => (
              <CharacterTile key={clip.take} variant="animation" name={clipWord(clip.state)} media={<StackedAlphaVideo src={clip.url} loop label={i18n._({ id: "{label} clip", message: "{label} clip", values: { label: clipWord(clip.state) } })} />} onSelect={() => undefined} />
            ))}
          </div>
          <div className="flex flex-wrap gap-3">
            <Button shape="pill" disabled={busy} onClick={() => void act(() => api.approveCompanionPackStage(companionId, "B"))}>{i18n._({ id: "Looks good, continue", message: "Looks good, continue" })}</Button>
            <Button variant="outline" shape="pill" disabled={busy || blocked} title={reason ?? undefined} onClick={() => make(true)}>{i18n._({ id: "Make it again", message: "Make it again" })}</Button>
          </div>
        </div>
      ) : waiting === "C" ? (
        <div className="flex flex-col gap-3">
          <p className="text-body text-foreground">{i18n._({ id: "Your talking character is ready. Watch it move, then decide.", message: "Your talking character is ready. Watch it move, then decide." })}</p>
          {job.preview && manifest.data ? <PreviewBox companionId={companionId} pack={manifest.data as unknown as CompanionPackData} baseUrl={job.preview.pack_url_base} /> : null}
          {manifest.isError ? <p role="status" className="text-body text-muted-foreground">{i18n._({ id: "The finished character could not be shown yet. Wait a moment and reload this page.", message: "The finished character could not be shown yet. Wait a moment and reload this page." })}</p> : null}
          <div className="flex flex-wrap gap-3">
            <Button shape="pill" disabled={busy} onClick={() => void act(() => api.approveCompanionPackStage(companionId, "C"))}>{i18n._({ id: "Use this character", message: "Use this character" })}</Button>
            <Button variant="outline" shape="pill" disabled={busy} onClick={() => void act(() => api.cancelCompanionPackJob(companionId))}>{i18n._({ id: "Not yet", message: "Not yet" })}</Button>
          </div>
        </div>
      ) : job.status === "failed" ? (
        <div className="flex flex-col gap-3">
          {chipsBlock}
          {playerBlock}
          {askBlock}
          {previewKept ? <p role="status" className="text-body text-muted-foreground">{i18n._({ id: "Your quick preview is still installed and works in the chat pane.", message: "Your quick preview is still installed and works in the chat pane." })}</p> : null}
          <div><Button variant="outline" shape="pill" disabled={busy || (job.mode !== "preview" && blocked)} title={reason ?? undefined} onClick={() => (job.mode === "preview" ? preview(false) : make(job.resumable !== true))}>{i18n._({ id: "Try again", message: "Try again" })}</Button></div>
        </div>
      ) : quickDone ? (
        <div className="flex flex-col gap-3">
          <p className="text-body text-foreground">{i18n._({ id: "Your quick preview is ready and installed. Watch it move.", message: "Your quick preview is ready and installed. Watch it move." })}</p>
          {chipsBlock}
          {playerBlock ?? (job.preview && manifest.data ? <PreviewBox companionId={companionId} pack={manifest.data as unknown as CompanionPackData} baseUrl={job.preview.pack_url_base} /> : null)}
          {askBlock}
          {manifest.isError ? <p role="status" className="text-body text-muted-foreground">{i18n._({ id: "The finished character could not be shown yet. Wait a moment and reload this page.", message: "The finished character could not be shown yet. Wait a moment and reload this page." })}</p> : null}
          <div className="flex flex-wrap gap-3">
            <Button shape="pill" disabled={busy || blocked} aria-describedby={reason ? reasonId : undefined} title={reason ?? undefined} onClick={() => make(false)}>{i18n._({ id: "Make higher quality", message: "Make higher quality" })}</Button>
            <Button variant="outline" shape="pill" disabled={busy} onClick={() => preview(true)}>{i18n._({ id: "Preview again", message: "Preview again" })}</Button>
            {job.eyes?.left?.length && (job.box || job.no_mouth) ? <Button variant="outline" shape="pill" disabled={busy} onClick={adjust}>{i18n._({ id: "Adjust the mouth and eyes", message: "Adjust the mouth and eyes" })}</Button> : null}
          </div>
        </div>
      ) : job.status === "done" ? (
        <p role="status" className="text-body text-foreground">{i18n._({ id: "Done. Your talking character is installed and shows in the chat pane.", message: "Done. Your talking character is installed and shows in the chat pane." })}</p>
      ) : null}
    </DialogSection>
    </>
  );
}
