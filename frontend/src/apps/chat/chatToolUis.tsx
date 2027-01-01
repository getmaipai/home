import { i18n } from "@lingui/core";
// The chat thread's tool-call renderers (spec sheet, artifact card, confirm,
// project, tool timeline), moved verbatim out of ChatPage.tsx
// (SHARED-THREAD-01). elementBindings.ts maps tool ids to these.
import { notify } from "@/lib/notify";
import { useMakingAvailability } from "@/apps/chat/useMakingAvailability";
import { createElement, useCallback, useContext, useEffect, useState, type MutableRefObject, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAui, useAuiState, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { TierSegment } from "@maipai/ui/src/elements/tier-segment";
import { ApprovalCard } from "@maipai/ui/src/elements/approval-card";
import { messageText } from "./chatMessageText";
import { QuickConfirm } from "@maipai/ui/src/elements/quick-confirm";
import { ElicitationForm } from "@maipai/ui/src/elements/elicitation-form";
import { SpecSheet } from "@maipai/ui/src/elements/spec-sheet";
import { ArtifactCard } from "@maipai/ui/src/elements/artifact-card";
import { ToolTimeline } from "@maipai/ui/src/elements/tool-timeline";
import { planStepList } from "@/apps/chat/planStepList";
import { planProgress } from "@/apps/chat/planProgress";
import { planStepTitle } from "@maipai/home-backend/src/lib/planStepTitle";
import { JobProgress, type JobStage } from "@maipai/ui/src/elements/job-progress";
import { ImageGeneration } from "@maipai/ui/src/elements/image-generation";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { ImageGallery } from "@maipai/ui/src/elements/image-gallery";
import { ImageEditContext } from "@maipai/ui/src/elements/attachment.aui";
import { picturesApi, type PictureCard } from "@/lib/picturesApi";
import { fitAskActions } from "@/lib/fitAsk";
import { etaLabel } from "@/lib/etaLabel";
import { VideoPlayer } from "@maipai/ui/src/elements/video-player";
import { videosApi, type VideoItem } from "@/lib/videosApi";
import { spatialActionItems } from "./spatialSoundActions";
import { filmsApi } from "@/lib/filmsApi";
import { askRemix } from "@/apps/chat/chatRemix";
import { MusicTrack } from "@maipai/ui/src/elements/music-track";
import { musicApi } from "@/lib/musicApi";
import { prepareClip, saveClip, shareClip } from "@/lib/shareClip";
import { useMusicTrackProps } from "@/apps/chat/MusicCardView";
import { useSongByline } from "@/apps/chat/useSongByline";
import { useVideoAdultMark } from "@/apps/chat/videoAdultMark";
import { usePictureAdultMark } from "@/apps/chat/pictureAdultMark";
import { adultBlobUrl } from "@/lib/adultLock";
import { LockTile } from "@maipai/ui/src/elements/adult-lock";
import { CreationHeader } from "@maipai/ui/src/elements/creation-header";
export { musicFileName, musicHint } from "@/apps/chat/MusicCardView";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
// The Elements' own smaller `Button` (not the dashboard `Button` this
// file otherwise uses), because this one renders as a sibling of Copy/
// Reload/etc INSIDE the assistant-ui action bar itself (matching what
// TooltipIconButton, thread.aui.tsx's own action-bar button, wraps) -
// the dashboard Button belongs to the surrounding page chrome, not this
// row.
import { Button } from "@maipai/ui/src/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import { Kbd } from "@maipai/ui/src/dashboard/components/ui/kbd";
import { useSurface } from "@maipai/ui/src/useSurface";
import { api, type StructuredPart, type TurnStats, type ProjectView } from "@/lib/api";
import { ArtifactOpenContext, ReloadMainThreadContext, ConfirmAskAnswerContext, AskFormSubmitContext, SendChatLineContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { parseTurnAsk, ASK_FORM_SUBMIT_TEXT, type AskAnswerArm, type AskFormValues, type AskSettled } from "@/apps/chat/chatAsk";
import { faviconUrl } from "@/apps/chat/chatThreadSlots";
import { formatTime, formatUnit } from "@/lib/format";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { errorLine } from "@/lib/hubReachability";

// SHELL-02 slice 3, the wiring table's "spec-sheet" row: weather's and
// almanac-date's own structured result (chatModelAdapter.ts's own
// tool-call part, built from `structured_part`) renders through the
// shipped Element, never Home-drawn prose. `useAssistantToolUI` is
// `@assistant-ui/react`'s own deprecated-but-supported render-only
// registration (its replacement, a client toolkit's own `render`, is
// shaped for a tool the FRONTEND can invoke - `parameters`, `execute` -
// which nothing here is: every package these results come from already
// ran, server-side, before this reply ever streamed). `visibleCount`
// is the whole row set - `SpecSheet`'s own progressive-reveal knob has
// nothing to progress against on an already-complete result. Any tool
// call whose name isn't registered here still renders through Thread's
// own built-in `ToolFallback` (thread.aui.tsx's default), unchanged.
export const SpecSheetToolRender: ToolCallMessagePartComponent<Record<string, never>, StructuredPart> = ({ result }) => {
  if (!result) return null;
  return <SpecSheet title={result.title} subtitle={result.subtitle} rows={result.rows} visibleCount={result.rows.length} />;
};
export const ArtifactCardToolRender: ToolCallMessagePartComponent<Record<string, never>, { id: string; version: number }> = ({ result }) => {
  const openArtifact = useContext(ArtifactOpenContext);
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ["artifact-current", result?.id],
    queryFn: () => api.artifactCurrent(result!.id),
    enabled: result !== undefined,
  });
  if (!result) return null;
  const data = query.data;
  // A code review caught this: on a failed fetch (the artifact later
  // deleted, a transient network error), `isLoading` settles to false
  // with `data` still undefined - without this branch the card was
  // stuck reading a non-spinning "Loading..." forever, never an error.
  const meta = data ? `${data.kind} · v${data.version}` : query.isError ? "Not available right now" : "Loading…";
  return <ProducedArtifactCard id={result.id} title={data?.title ?? "Document"} meta={meta} generating={query.isLoading} onOpen={() => openArtifact(result.id)} onShowInLibrary={() => navigate("/files")} />;
};

export function ProducedArtifactCard({ id, title, meta, generating, onOpen, onShowInLibrary }: { id: string; title: string; meta: string; generating: boolean; onOpen: () => void; onShowInLibrary: () => void }) {
  const MoreIcon = getIcon("more-horizontal");
  return (
    <div className="flex w-full max-w-sm items-center gap-1" data-slot="produced-artifact-card">
      <ArtifactCard className="min-w-0 flex-1" title={title} meta={meta} generating={generating} onClick={onOpen} />
      <div className="shrink-0">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label={i18n._({ id: "More", message: "More" })}>
              <MoreIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={onOpen}>{i18n._({ id: "Open", message: "Open" })}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { window.location.assign(`/api/artifacts/${encodeURIComponent(id)}/export`); }}>{i18n._({ id: "Download", message: "Download" })}</DropdownMenuItem>
            <DropdownMenuItem onSelect={onShowInLibrary}>{i18n._({ id: "Show in Library", message: "Show in Library" })}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}


function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.tagName === "SELECT";
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

// APPROVE-CARD-02: map the server-parked ask to the kit's shipped
// ApprovalCard. The tool-call part carries `{package_id, open, turn_id}`;
// answering still sends a genuinely new turn through Home's lifted handler.
export const ConfirmToolRender: ToolCallMessagePartComponent<Record<string, never>, { package_id: string; open: boolean; prompt?: string; turn_id: string; fields?: Array<{ key: string; type: "string" | "number"; value: string | number }> }> = function ConfirmToolRender({ result }) {
  const respond = useContext(ConfirmAskAnswerContext);
  const createdAt = useAuiState((state) => state.message.createdAt);
  // A reply after this one means the ask was answered or passed over: the
  // hub clears a parked ask on the next turn, and a reload reads it closed
  // (conversationHistory.ts). Live, `open` stays true on this stored
  // result, so the card closes itself once it is no longer the last message.
  const isLast = useAuiState((state) => state.message.isLast);
  const pointer = useSurface().pointer;
  const turnId = result?.turn_id;
  const open = result?.open === true && isLast;
  const [values, setValues] = useState<Record<string, string | number>>(() => Object.fromEntries((result?.fields ?? []).map((field) => [field.key, field.value])));
  // APPROVE-CALM-01: Ctrl (or Cmd) and Enter approve the one open ask,
  // except while the person is typing somewhere (the composer's own keys).
  useEffect(() => {
    if (!open || !turnId) return;
    let answered = false;
    const onKeyDown = (event: KeyboardEvent) => {
      if (answered || event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.defaultPrevented || isTypingTarget(event.target)) return;
      event.preventDefault();
      answered = true;
      respond(turnId, true, result?.fields?.length ? Object.fromEntries(result.fields.filter((field) => values[field.key] !== field.value).map((field) => [field.key, values[field.key]!])) : undefined);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, turnId, respond, values, result?.fields]);
  // An answered or passed-over ask draws no buttons.
  if (!result || !open || !turnId || result.prompt) return null;
  const ShieldCheckIcon = getIcon("shield-check");
  const createdAtDate = createdAt instanceof Date ? createdAt : createdAt ? new Date(createdAt) : undefined;
  const waitingSince = createdAtDate && !Number.isNaN(createdAtDate.getTime())
    ? ` Waiting since ${formatTime(createdAtDate)}`
    : "";
  return (
    <ApprovalCard
      state="request"
      icon={<ShieldCheckIcon aria-hidden />}
      title={i18n._({ id: "Go ahead?", message: "Go ahead?" })}
      subtitle={`Nothing happens until you choose.${waitingSince}`}
      fields={result.fields?.map((field) => ({ key: field.key, label: field.key, type: field.type, value: values[field.key] ?? field.value }))}
      onFieldChange={(name, value) => setValues((current) => ({ ...current, [name]: value }))}
      allowHint={pointer === "fine" ? <Kbd aria-hidden>{IS_MAC ? "⌘ ↵" : "Ctrl ↵"}</Kbd> : undefined}
      onAllowOnce={() => respond(turnId, true, result.fields?.length ? Object.fromEntries(result.fields.filter((field) => values[field.key] !== field.value).map((field) => [field.key, values[field.key]!])) : undefined)}
      onDeny={() => respond(turnId, false)}
    />
  );
};

/** SHB-22: true when the reply text already contains the question the card would show. Case and spacing do not matter. */
export function sameQuestionSaid(replyText: string, prompt: string): boolean {
  const flat = (text: string): string => text.toLocaleLowerCase().replace(/\s+/g, " ").trim();
  return flat(prompt) !== "" && flat(replyText).includes(flat(prompt));
}

/** A compact Yes/Cancel affordance for the latest still-pending ask. Both actions use the ordinary chat turn path. */
export const QuickConfirmToolRender: ToolCallMessagePartComponent<Record<string, never>, { package_id: string; open: boolean; prompt?: string; turn_id: string }> = ({ result }) => {
  const respond = useContext(ConfirmAskAnswerContext);
  const isLast = useAuiState((state) => state.message.isLast);
  // SHB-22: the reply above already says the question, so the card does not print it a second time (it stays as the buttons' description).
  const said = useAuiState((state) => result?.prompt ? sameQuestionSaid(messageText(state.message), result.prompt) : false);
  if (!result?.open || !isLast || !result.turn_id || !result.prompt) return null;
  return <QuickConfirm message={result.prompt} hideMessage={said} onConfirm={() => respond(result.turn_id, true)} onCancel={() => respond(result.turn_id, false)} />;
};

// FORM-CHAT-WEB-01: the typed package ask, drawn by the kit ElicitationForm (a registered render: it
// returns only the Element). The part's result is the hub's `TurnValue.ask`; anything that does not
// parse draws nothing, and the reply's own text (the prompt) stays. Submit sends a new turn; a refusal
// comes back through `onSettled` into the form's own error. Values stay in the Element's state and the
// request (rule 6a). Once a later message exists the form is no longer open, so it draws nothing,
// the same close rule as the confirm card.
export const AskToolRender: ToolCallMessagePartComponent<Record<string, never>, unknown> = function AskToolRender({ result }) {
  const submit = useContext(AskFormSubmitContext);
  const isLast = useAuiState((state) => state.message.isLast);
  const [state, setState] = useState<"request" | "accepted" | "declined">("request");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Sending adds the person's line after this message, so `isLast` turns false at once; a form that was
  // submitted stays to show its accepted state or its refusal.
  const [sent, setSent] = useState(false);
  const ask = parseTurnAsk(result);
  if (!ask || (state === "request" && !isLast && !sent)) return null;
  return (
    <ElicitationForm
      server="MaiPai"
      message={ask.prompt}
      fields={ask.fields}
      state={state}
      submitting={submitting}
      error={error}
      onDecline={() => setState("declined")}
      onSubmit={(values) => {
        setError(null);
        setSubmitting(true);
        setSent(true);
        submit(ask.turn_id, values, (outcome) => {
          setSubmitting(false);
          if (outcome.ok) setState("accepted");
          else setError(outcome.message);
        });
      }}
    />
  );
};

// PROJECT-PROGRESS-01: once a project finishes with a real posted
// artifact, this replaces the JobProgress card below with the exact same
// artifact-card render ArtifactCardToolRender above uses for a
// `write_document` turn - a small dedicated component rather than
// reusing that one directly (its own type is a `ToolCallMessagePartComponent`,
// shaped for `useAssistantToolUI`'s full prop set, not a bare `{id}`
// caller). Same query key (`["artifact-current", id]`) as that render,
// so the two share a cache entry if a reload's own real `artifact` field
// ever fetches the identical id.
export function ProjectFinishedArtifact({ id }: { id: string }) {
  const openArtifact = useContext(ArtifactOpenContext);
  const reloadMainThread = useContext(ReloadMainThreadContext);
  const navigate = useNavigate();
  const query = useQuery({ queryKey: ["artifact-current", id], queryFn: () => api.artifactCurrent(id) });
  const data = query.data;
  const meta = data ? `${data.kind} · v${data.version}` : query.isError ? "Not available right now" : "Loading…";
  // Jesse, live-found 2026-09-27: "auto open the canvas when the book
  // is ready... this should be the default." This component only ever
  // mounts live: a reload turns a finished project's row into a plain
  // `write_document`-shaped artifact (chatHistoryAdapter.ts's own #182
  // rule hides `row.project` once `row.artifact` is set), so there is
  // no "reopening old history" case here to guard against the way
  // chatModelAdapter.ts's own onArtifactReady comment has to - every
  // mount of this component genuinely means the artifact just became
  // available in front of whoever has this thread open right now.
  //
  // `reloadMainThread()` rides the SAME effect (Jesse, live-found the
  // same day): without it, the surrounding reply text stayed on its own
  // stream-time "Creating…" wording until ProjectResultReload's own,
  // separate notification poll (up to 15s later) happened to catch up -
  // two different events, on two different timers, for what reads as
  // one "it's done" moment. This reload picks up post.ts's own corrected
  // replyText ("<title> is ready.") the moment the SAME poll tick that
  // opens the canvas sees the project is done, not on a second, slower
  // poll's own schedule.
  useEffect(() => {
    openArtifact(id);
    reloadMainThread();
  }, [id, openArtifact, reloadMainThread]);
  return <ProducedArtifactCard id={id} title={data?.title ?? "Document"} meta={meta} generating={query.isLoading} onOpen={() => openArtifact(id)} onShowInLibrary={() => navigate("/files")} />;
}

// PROJECT-PROGRESS-01 (issue #180): a project's own dependency-graph
// plan has no percentage or per-step label to report (steps.ts's own
// header) - v1's whole "how far along" signal is which step is still
// pending/running versus already settled. `done`/`failed`/`skipped` all
// count as settled: nothing further ever runs on any of them, so the
// progress bar should already credit them, not just `done`.
export function projectStages(steps: ProjectView["steps"]): JobStage[] {
  return steps.map((step) => ({ name: step.stepId, weight: 1 }));
}

export function projectStageIndex(steps: ProjectView["steps"]): number {
  const index = steps.findIndex((step) => step.state === "pending" || step.state === "running");
  return index === -1 ? steps.length : index;
}

// The design record's own poll interval - fast enough to read as "alive"
// (issue #180's own ask: ChatGPT-style visible progress, not silence),
// slow enough not to be a real load for a household hub (ModelsSection.tsx's
// own model-download job poll is the precedent this mirrors, 1s there
// since that download job DOES report a real byte-progress percentage;
// this one only ever moves once a whole step settles, so 2s is plenty).
export const PROJECT_POLL_MS = 2000;

// A terminal (`done`/`failed`) project with no `posted_artifact` yet is
// either the brief FK-race window post.ts's own header names (resolves
// within one more tick almost always - postProjectResult() saves the
// state and posts the artifact in the same synchronous pass) or a
// project started from an incognito thread (post.ts never creates one
// there - "no thread to post to"). This caps the extra polling to a
// handful of ticks so the second case gives up instead of polling
// forever for a card that will never arrive - a code review's own
// finding: the first cut stopped polling the instant `done` appeared, no
// matter whether the artifact had actually landed yet.
export const PROJECT_SETTLED_ARTIFACT_POLL_LIMIT = 5;

// react-query's own function-form `refetchInterval` is this file's
// idiomatic way to poll (every other tool-call render here - SpecSheet,
// ArtifactCard above - already reads through `useQuery`, never a
// hand-rolled `setInterval`) - the STOP condition it implements is
// ModelsSection.tsx's own precedent ("poll the active job while it's
// actually in flight; stop as soon as it lands on ready/failed so an
// idle page never keeps a timer running"), the same rule applied here to
// a project's own terminal states.
export const ProjectToolRender: ToolCallMessagePartComponent<Record<string, never>, { id: string }> = ({ result }) => {
  const query = useQuery({
    queryKey: ["project", result?.id],
    queryFn: () => api.project(result!.id),
    enabled: result !== undefined,
    refetchInterval: (q) => {
      // A persistently failing poll (the project row gone, a transient
      // error) never gets hammered every 2s forever - a code review's
      // own finding: this had no error branch at all before, so a
      // permanent fetch failure polled indefinitely with nothing ever
      // shown.
      if (q.state.status === "error") return false;
      const data = q.state.data;
      if (!data) return PROJECT_POLL_MS;
      if (data.state === "cancelled") return false;
      const settled = data.state === "done" || data.state === "failed";
      if (!settled) return PROJECT_POLL_MS;
      return data.posted_artifact || q.state.dataUpdateCount >= PROJECT_SETTLED_ARTIFACT_POLL_LIMIT ? false : PROJECT_POLL_MS;
    },
  });
  if (!result) return null;
  const project = query.data;
  if (!project) {
    // A persistently failing fetch gets a real (if quiet) line, not
    // silence forever - the same isError branch ArtifactCardToolRender/
    // ProjectFinishedArtifact below already have for their own fetch.
    if (query.isError) return <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Couldn't check on this project right now.", message: "Couldn't check on this project right now." })} />;
    // Nothing to show yet on the very first, still-in-flight poll - the
    // reply's own text already told the person the project started
    // (tool.ts's own `runStartProjectTool()` phrasing), so a brief gap
    // with no card here reads as "the reply is still settling," not as
    // silence.
    return null;
  }
  // On finish, the artifact card takes over from the progress bar - the
  // design record's own "the live tab needs to show the posted artifact
  // without a reload." Checked for `failed` too, not just `done`: post.ts's
  // own header posts a real document either way (a failure summary for
  // `failed`), only `cancelled` posts nothing.
  if ((project.state === "done" || project.state === "failed") && project.posted_artifact) {
    return <ProjectFinishedArtifact id={project.posted_artifact.id} />;
  }
  if (project.state === "failed") {
    return <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={project.error ? i18n._({ id: "{title} didn't finish: {error}", message: "{title} didn't finish: {error}", values: { title: project.title, error: project.error } }) : i18n._({ id: "{title} didn't finish.", message: "{title} didn't finish.", values: { title: project.title } })} />;
  }
  if (project.state === "cancelled") {
    return <p className="text-muted-foreground text-sm">{i18n._({ id: "{title} was cancelled.", message: "{title} was cancelled.", values: { title: project.title } })}</p>;
  }
  const stages = projectStages(project.steps);
  const stageIndex = projectStageIndex(project.steps);
  return (
    <JobProgress
      title={project.title}
      stages={stages}
      stageIndex={stageIndex}
      stageProgress={0}
      eta={`Step ${Math.min(stageIndex + 1, stages.length)} of ${stages.length}`}
      onCancel={() => {
        void api
          .cancelProject(project.id)
          .then(() => query.refetch())
          .catch(() => {
            /* the next poll tick (still running while a cancel is in flight) settles this either way */
          });
      }}
    />
  );
};

const FILM_STAGES = ["Plan", "Cast", "Stills", "Clips", "Music", "Assemble"] as const;
export const FILM_POLL_ACTIVE_MS = 1_000;
export const FILM_POLL_IDLE_MS = 5_000;
function useFilmCard(id: string | undefined) {
  return useQuery({
    queryKey: ["film", id], queryFn: ({ signal }) => filmsApi.get(id!, signal), enabled: id !== undefined,
    refetchInterval: (q) => {
      if (q.state.status === "error") return false;
      const data = q.state.data;
      if (!data) return FILM_POLL_ACTIVE_MS;
      if (["done", "failed", "cancelled"].includes(data.state)) return false;
      return data.state === "planning" || data.state === "running" ? FILM_POLL_ACTIVE_MS : FILM_POLL_IDLE_MS;
    },
  });
}
export const FilmToolRender: ToolCallMessagePartComponent<Record<string, never>, { id: string }> = ({ result }) => {
  const query = useFilmCard(result?.id);
  const film = query.data;
  if (!result || film?.state === "done") return null;
  if (film?.state === "failed" || film?.state === "cancelled") return <JobProgress title={film.plan?.title ?? "Film"} stages={FILM_STAGES.map(name => ({ name, weight: 1 }))} stageIndex={FILM_STAGES.length} stageProgress={0} outcome={{ status: film.state, summary: film.error_line ?? (film.state === "cancelled" ? "This film was cancelled." : "This film did not finish.") }} downloadState={film.state === "failed" ? "failed" : undefined} onRetry={film.state === "failed" ? () => { void filmsApi.resume(film.id).then(() => query.refetch()).catch(() => query.refetch()); } : undefined} copy={{ retry: "Resume" }} />;
  const stageIndex = Math.max(0, FILM_STAGES.indexOf(film?.stage ?? "Plan"));
  const ratio = film && film.total_steps > 0 ? Math.max(0, Math.min(1, film.done_steps / film.total_steps)) : 0;
  const scaled = ratio * FILM_STAGES.length;
  const index = film?.stage ? stageIndex : Math.min(FILM_STAGES.length - 1, Math.floor(scaled));
  const progress = film?.stage ? Math.max(0, Math.min(1, scaled - index)) : scaled - index;
  const plan = film?.plan;
  const notes = film?.state === "waiting_for_go" && plan ? [plan.summary, ...plan.shots.map((shot, i) => `Shot ${i + 1}: ${shot.still}`)] : film?.note ? [film.note] : undefined;
  const actions = film?.state === "waiting_for_go"
    ? [{ id: "go", label: "Go", primary: true, onSelect: () => { void filmsApi.go(film.id).then(() => query.refetch()).catch(() => query.refetch()); } }]
    : undefined;
  const summary = query.isError ? "I couldn't find this film. Check that it is still in your Library." : undefined;
  return <JobProgress title={plan?.title ?? "Film"} stages={FILM_STAGES.map(name => ({ name, weight: 1 }))} stageIndex={index} stageProgress={progress} eta={summary ?? (!film || film.state === "planning" ? "Loading film…" : `${Math.round(ratio * 100)}%`)} notes={notes} actions={actions} onCancel={film?.state === "running" ? () => { void filmsApi.cancel(film.id).then(() => query.refetch()).catch(() => query.refetch()); } : undefined} cancelable={film?.state === "running"} />;
};

export const FilmPlayerToolRender: ToolCallMessagePartComponent<Record<string, never>, { id: string }> = ({ result }) => {
  const query = useFilmCard(result?.id);
  const film = query.data;
  if (!result || film?.state !== "done" || !film.film_file_id) return null;
  return <VideoPlayer status="ready" prompt={film.plan?.title ?? "Film"} src={`/api/files/${encodeURIComponent(film.film_file_id)}/content`} {...(film.note ? { notice: film.note } : {})} actionItems={film.plan ? [...film.plan.shots.slice(0, 6).map((shot, i) => ({ key: shot.id, label: `Redo a shot ${i + 1}`, when: ["ready" as const], onSelect: () => { void filmsApi.redoShot(film.id, shot.id).then(() => query.refetch()).catch(() => query.refetch()); } })), { key: "music", label: "Change the music", when: ["ready" as const], onSelect: () => { void filmsApi.music(film.id).then(() => query.refetch()).catch(() => query.refetch()); } }] : undefined} />;
};


// APPROVE-CARD-01: computes the actual send callback and provides it
// through `ConfirmAskAnswerContext` - mounted at the top of
// `AssistantRuntimeProvider` as a sibling of `Thread`, never nested
// inside it, the place `useAui()` resolves to the thread-level composer
// rather than a message/part-scoped one (`ConfirmAskAnswerContext`'s own
// doc comment has the live "Composer is not available" failure this
// fixed). `askAnswerRef` is armed here, synchronously, before the
// composer send - the same single-shot shape `pendingSpeechRef` already
// uses for VOICE-LIVE-02's live voice session; `chatModelAdapter.ts`'s
// own `consumeAskAnswer()` reads AND resets it.
export function ConfirmAskAnswerProvider({ askAnswerRef, children }: { askAnswerRef: MutableRefObject<AskAnswerArm | undefined>; children: ReactNode }) {
  const aui = useAui();
  const respond = useCallback(
    (turnId: string, approved: boolean, edit?: Record<string, string | number>) => {
      // What the person changed on the card goes with their yes, or the hub runs the original action.
      askAnswerRef.current = { turnId, approved, ...(edit && Object.keys(edit).length ? { edit } : {}) };
      aui.composer.setText(approved ? "Yes" : "No");
      void Promise.resolve(aui.composer.send());
    },
    [aui, askAnswerRef],
  );
  // FORM-CHAT-WEB-01: a form Submit arms its values the same way; the composer text is the fixed line
  // (the hub ignores it), so nothing the person typed is sent.
  const submitForm = useCallback(
    (turnId: string, values: AskFormValues, onSettled: (outcome: AskSettled) => void) => {
      askAnswerRef.current = { turnId, values, onSettled };
      aui.composer.setText(ASK_FORM_SUBMIT_TEXT);
      void Promise.resolve(aui.composer.send());
    },
    [aui, askAnswerRef],
  );
  // MAIL-CARD-01: a card's button says its own line, so nothing typed in the composer is lost or sent with it.
  const sendLine = useCallback(
    (line: string) => {
      aui.thread.append(line);
    },
    [aui],
  );
  return (
    <ConfirmAskAnswerContext.Provider value={respond}>
      <AskFormSubmitContext.Provider value={submitForm}>
        <SendChatLineContext.Provider value={sendLine}>{children}</SendChatLineContext.Provider>
      </AskFormSubmitContext.Provider>
    </ConfirmAskAnswerContext.Provider>
  );
}

// ReloadMainThreadContext's own provider - the same "call useAui() once,
// correctly scoped, hand the closure down" shape as ConfirmAskAnswerProvider
// above. `void` on the returned promise: ProjectFinishedArtifact's own
// effect (the one caller) fires this alongside openArtifact(), not
// something that needs awaiting there.
export function ReloadMainThreadProvider({ children }: { children: ReactNode }) {
  const aui = useAui();
  const reload = useCallback(() => {
    // A background refresh's own failure (a transient network error, a
    // thread switched away from before this lands) is never worth
    // surfacing - the live poll driving ProjectFinishedArtifact already
    // has the canvas open and correct; this is only ever a courtesy
    // resync of the surrounding text, not something anything else here
    // waits on. Caught, not left to become an unhandled rejection: `void`
    // alone discards the reference but not a real rejection.
    aui.threads.reloadMainThread().catch(() => {});
  }, [aui]);
  return <ReloadMainThreadContext.Provider value={reload}>{children}</ReloadMainThreadContext.Provider>;
}


// TOOL-EVENTS-01's own frontend half, consumer before producer (the same
// order slice 5(a)'s sources card and slice 4's artifact card landed in):
// chatModelAdapter.ts already parses tool_call/tool_result/tool_error
// (spec-v0.1.16) into a `{callId, packageId, state}[]` synthetic tool-
// call part, `toolName: "tool_timeline"` - fixed, matching the reserved-
// name list `weather`/`almanac-date`/`sources` already keep (never a
// package's own id). Nothing in the running app emits it yet (the
// backend half of TOOL-EVENTS-01 hasn't landed), so this renders nothing
// live today - covered by chatModelAdapter.test.ts and ChatPage.
// test.tsx's own scripted-stream cases instead.
// `label` (COORDINATOR, 2026-09-22): spec-v0.1.17 will add an optional
// human label to `tool_call` (a manifest's own `tool_label`, "Checking
// the weather for Seattle" - the gap this file's own comment above named
// back to the lane). Not on the currently pinned spec-v0.1.16 shape, so
// `chatModelAdapter.ts` never sets it and this always falls back to the
// package id today - the seam is here so the chip starts reading a real
// label automatically the moment a later pin bump's adapter change
// starts providing one, with no render-side change needed then.
export type TimelineCall = { callId: string; packageId: string; label?: string; state: "running" | "ok" | "error"; failureKind?: string; sites?: { host: string; url: string }[] };
export const TIMELINE_VERB: Record<TimelineCall["state"], string> = {
  running: "Running",
  ok: "Ran",
  error: "Failed",
};
/** RESEARCH-TIER-01: a search step reads as what it did ("Searched · why the series ended"), not as a tool run. */
const SEARCH_VERB: Record<TimelineCall["state"], string> = { running: "Searching", ok: "Searched", error: "Failed" };
/** RESEARCH-PLAN-CARD-01: the plan's sub-questions are steps of the same row, read as "Planned · why the series ended". */
export const PLAN_STEP_PACKAGE = "research_plan";
export const timelineVerb = (call: Pick<TimelineCall, "packageId" | "state">): string => (call.packageId === PLAN_STEP_PACKAGE ? "Planned" : call.packageId === "websearch" ? SEARCH_VERB[call.state] : TIMELINE_VERB[call.state]);
export const ToolTimelineIcon = getIcon("wrench");

export function toolTimelineRestingLabel(stepCount: number, stats: TurnStats | undefined, siteCount = 0): string {
  const totalTimeMs = stats?.total_time_ms;
  // RESEARCH-TIER-01: counts only ("5 steps, 12 sites"), never a query or an address.
  const sites = siteCount;
  if (totalTimeMs == null) return i18n._({ id: "{count, plural, one {# tool call} other {# tool calls}}{sites, plural, =0 {} one {, # site} other {, # sites}}", message: "{count, plural, one {# tool call} other {# tool calls}}{sites, plural, =0 {} one {, # site} other {, # sites}}", values: { count: stepCount, sites } });
  if (totalTimeMs < 60_000) {
    const seconds = Math.round(totalTimeMs / 1000);
    return i18n._({ id: "Worked for {seconds, plural, one {# second} other {# seconds}}, {steps, plural, one {# step} other {# steps}}{sites, plural, =0 {} one {, # site} other {, # sites}}", message: "Worked for {seconds, plural, one {# second} other {# seconds}}, {steps, plural, one {# step} other {# steps}}{sites, plural, =0 {} one {, # site} other {, # sites}}", values: { seconds, steps: stepCount, sites } });
  }
  const minutes = Math.round(totalTimeMs / 60_000);
  return i18n._({ id: "Worked for {minutes, plural, one {# minute} other {# minutes}}, {steps, plural, one {# step} other {# steps}}{sites, plural, =0 {} one {, # site} other {, # sites}}", message: "Worked for {minutes, plural, one {# minute} other {# minutes}}, {steps, plural, one {# step} other {# steps}}{sites, plural, =0 {} one {, # site} other {, # sites}}", values: { minutes, steps: stepCount, sites } });
}

export const ToolTimelineToolRender: ToolCallMessagePartComponent<Record<string, never>, TimelineCall[]> = ({ result }) => {
  const [open, setOpen] = useState(false);
  const stats = useAuiState((s) => s.message.metadata?.custom?.stats as TurnStats | undefined);
  const messageStatus = useAuiState((s) => s.message.status);
  if (!result?.length) return null;
  const running = result.some((call) => call.state === "running");
  const planCalls = result.filter((call) => call.packageId === PLAN_STEP_PACKAGE);
  const outcome = messageStatus?.type === "running" ? "running" : messageStatus?.type === "complete" ? "done" : "failed";
  const planInputs = planCalls.map((call) => ({ toolName: call.packageId, label: planStepTitle(call.label ?? "") ?? "Research" }));
  const planSteps = planStepList(planInputs, outcome).map((step, index) => ({
    id: `${planCalls[index]?.callId ?? "plan"}-${index}`,
    label: step.label,
    state: step.state === "running" ? "active" as const : step.state,
  }));
  const progress = planProgress(planSteps.map((step) => ({ state: step.state === "active" ? "running" as const : step.state })));
  // CHAT-CALM-ERRORS-01c (design section 10): a failed call's raw details
  // live in the action bar's one details control (chatThreadSlots.tsx),
  // never in a box under the timeline.
  return (
    <ToolTimeline
      steps={result.filter((call) => call.packageId !== PLAN_STEP_PACKAGE).map((call) => ({ verb: timelineVerb(call), chip: call.label ?? call.packageId, icon: ToolTimelineIcon, sites: call.sites }))}
      visibleSteps={result.filter((call) => call.packageId !== PLAN_STEP_PACKAGE).length}
      streaming={running}
      open={open}
      onOpenChange={setOpen}
      activeLabel="Working…"
      restingLabel={toolTimelineRestingLabel(result.filter((call) => call.packageId !== PLAN_STEP_PACKAGE).length || result.length, stats, new Set(result.flatMap((call) => call.sites?.map((site) => site.host) ?? [])).size)}
      // No producer for a per-file diff-stat summary anywhere in Home
      // today (the kit's own upstream use is a coding-agent timeline) -
      // a named gap, not invented data.
      stats={[]}
      {...(planSteps.length ? { plan: { steps: planSteps, progress: progress ?? "" } } : {})}
      // SRC-ICON-01's own proxy (never the shipped default).
      faviconUrl={faviconUrl}
    />
  );
};


// IMGGEN-UI-01: a picture the person asked for. The turn names the job (`TurnValue.picture`); the card polls Home
// for it. Two tool-call parts share one query, each drawing one shipped Element: "picture_progress" is the kit's
// ImageGeneration while a picture is being made (the prompt's shimmer card, elapsed time, a bar and a Stop control), "picture" is the finished pictures
// through the same image gallery every answer uses (so Edit opens the editor) or, when nothing came, the kit's
// ErrorState with a Try again.
const PICTURE_POLL_MS = 700;
const PICTURE_SETTLED = new Set(["done", "failed", "cancelled"]);

function usePictureCard(id: string | undefined) {
  return useQuery({
    queryKey: ["picture", id],
    queryFn: ({ signal }) => picturesApi.card(id!, signal),
    enabled: id !== undefined,
    refetchInterval: (q) => (q.state.status === "error" || (q.state.data && ("locked" in q.state.data || PICTURE_SETTLED.has(q.state.data.state))) ? false : PICTURE_POLL_MS),
  });
}

function galleryImagesOf(card: PictureCard) {
  return card.files.map((file) => ({
    id: file.id,
    src: file.url,
    alt: file.alt,
    caption: [file.seed !== null ? `Seed ${file.seed}` : null, file.steps !== null ? `${file.steps} steps` : null, file.ms !== null ? `${(file.ms / 1000).toFixed(1)} s` : null].filter(Boolean).join(" · "),
  }));
}

/** ADULT-LOCK-07: an image tag cannot send the unlock header, so an adult-only picture is fetched with it into a blob URL (until then the gallery shows its placeholder). */
function useAdultPictureUrls(card: PictureCard | undefined): Map<string, string> {
  const [urls, setUrls] = useState<Map<string, string>>(() => new Map());
  const adultOnly = card?.adult?.made_audience === "adult-only";
  const key = adultOnly && card ? card.files.map((file) => file.url).join("|") : "";
  useEffect(() => {
    if (!key) { setUrls((now) => (now.size ? new Map() : now)); return; }
    let alive = true;
    void Promise.all(key.split("|").map(async (path) => [path, await adultBlobUrl(path)] as const)).then((pairs) => {
      if (!alive) return;
      const next = new Map<string, string>();
      for (const [path, url] of pairs) if (url) next.set(path, url);
      setUrls(next);
    });
    return () => { alive = false; };
  }, [key]);
  return urls;
}

export const PictureProgressToolRender: ToolCallMessagePartComponent<Record<string, never>, { id?: string; locked?: true }> = ({ result }) => {
  const query = usePictureCard(result?.id);
  const card = query.data && "locked" in query.data ? null : query.data;
  const active = card !== undefined && card !== null && (card.state === "queued" || card.state === "running");
  const [tick, setTick] = useState(() => Date.now());
  const [fetchedAt, setFetchedAt] = useState(() => Date.now());
  useEffect(() => { if (card) setFetchedAt(Date.now()); }, [card]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);
  if (!result || !card || !active) return null;
  const elapsedSeconds = Math.max(0, Math.round((card.elapsed_ms + Math.max(0, tick - fetchedAt)) / 1000));
  const pendingActions = card.state === "queued" ? fitAskActions(card.fit_ask, () => { void query.refetch(); }) : undefined;
  return (
    <ImageGeneration
      prompt={card.prompt}
      generating
      size="large"
      progress={Math.max(2, card.percent)}
      statusLabel={card.label || "Making your picture"}
      elapsedLabel={formatUnit(elapsedSeconds, "second", { unitDisplay: "narrow" })}
      sizeLabel={card.size.replace("x", " × ")}
      {...(card.preview_url ? { previewSrc: card.preview_url, ...(card.preview_step !== null ? { previewStep: card.preview_step } : {}), ...(card.steps !== null ? { steps: card.steps } : {}) } : {})}
      {...(etaLabel(card.eta_seconds, { short: true }) ? { etaLabel: etaLabel(card.eta_seconds, { short: true })! } : {})}
      {...(pendingActions ? { pendingActions } : {})}
      stopLabel="Stop"
      onStop={() => { void picturesApi.stop(card.stop_id).then(() => query.refetch()).catch(() => query.refetch()); }}
    />
  );
};

export const PictureToolRender: ToolCallMessagePartComponent<Record<string, never>, { id?: string; locked?: true }> = ({ result }) => {
  const query = usePictureCard(result?.id);
  const [retrying, setRetrying] = useState(false);
  // ENGINE-STATUS-MEDIA-01: the actions that ask for a new picture are greyed out, with the reason as their hint, while the engine cannot take work.
  const making = useMakingAvailability("image");
  const edit = useContext(ImageEditContext);
  const card = query.data && "locked" in query.data ? null : query.data;
  const adultMark = usePictureAdultMark(card ?? { id: result?.id ?? "", adult: null }, () => { void query.refetch(); });
  const adultUrls = useAdultPictureUrls(card ?? undefined);
  if (!result) return null;
  if (result.locked || (query.data && "locked" in query.data)) return createElement(VideoPlayer, { locked: true, making: query.data && "locked" in query.data ? query.data.making : false });
  if (!card) {
    if (!query.isError) return null;
    const errorCard = <ErrorState layout="inline" title={i18n._({ id: "I couldn't check on that picture", message: "I couldn't check on that picture" })} detail="Reload the chat to try again." retrying={false} />;
    return errorCard;
  }
  if (card.files.length > 0) {
    // The gallery's hover Edit affordance stays useful on a pointer; the explicit gallery action is always visible,
    // including on touch. Both are kit props and open the same editor target.
    const target = (image: { id: string; src: string; alt: string }) => ({ id: image.id, name: image.alt || "picture", src: image.src });
    const editable = (image: { id: string; src: string; alt: string }) => Boolean(edit && (!edit.canEdit || edit.canEdit(target(image))));
    const editActions = edit ? card.files.flatMap((file, index) => {
      const image = { id: file.id, src: file.url, alt: file.alt };
      return editable(image) ? [{ id: `edit-picture-${file.id}`, label: card.files.length === 1 ? "Edit" : `Edit picture ${index + 1}`, onSelect: () => edit.onEdit(target(image)) }] : [];
    }) : [];
    const qualityActions = card.switch_to && card.can_vary ? [{
      id: "switch-quality",
      label: card.switch_to === "detailed" ? "Make it Boost" : "Make it Standard",
      hint: making.reason ?? (card.switch_to === "detailed" ? "More detail, a little slower" : "Faster, a few seconds"),
      disabled: retrying || making.disabled,
      onSelect: () => { setRetrying(true); void picturesApi.again(card.id, card.switch_to!).then(() => query.refetch()).catch(() => undefined).finally(() => setRetrying(false)); },
    }] : [];
    const maxActions = card.max_offered && card.can_vary ? [{
      id: "make-max",
      label: "Make it Max",
      hint: making.reason ?? "The best quality. Other jobs wait while it works",
      disabled: retrying || making.disabled,
      onSelect: () => { setRetrying(true); void picturesApi.again(card.id, "detailed", undefined, "max").then(() => query.refetch()).catch(() => undefined).finally(() => setRetrying(false)); },
    }] : [];
    const remixActions = card.can_vary ? [{ id: "remix", label: "Remix", hint: making.reason ?? "Change the words and make a new one", disabled: retrying || making.disabled, onSelect: () => { void askRemix("picture", card.prompt).then((words) => { if (!words) return; setRetrying(true); void picturesApi.again(card.id, undefined, words).then(() => query.refetch()).catch(() => undefined).finally(() => setRetrying(false)); }); } }] : [];
    const gallery = (
      <>
      <ImageGallery
        images={adultUrls.size || card.adult?.made_audience !== "adult-only" ? galleryImagesOf(card).map((image) => ({ ...image, src: adultUrls.get(image.src) ?? image.src })) : galleryImagesOf(card).map((image) => ({ ...image, src: "" }))}
        maxVisible={4}
        size="large"
        {...(edit ? { onEditImage: (image: { id: string; src: string; alt: string }) => edit.onEdit(target(image)), canEditImage: editable, editLabel: edit.label ?? "Edit picture" } : {})}
        /* IMGGEN-QUALITY-01: the on-the-fly choice. A Quick picture offers Detailed (slower, finer); a Detailed one offers Quick. No model names. */
        {...(editActions.length + qualityActions.length + remixActions.length + maxActions.length + adultMark.actions.length > 0 ? { actions: [...editActions, ...remixActions, ...qualityActions, ...maxActions, ...adultMark.actions] } : {})}
      />
      {adultMark.dialog}
      </>
    );
    return gallery;
  }
  if (card.state === "failed" || card.state === "cancelled") {
    const failure = (
      <ErrorState
        layout="inline"
        title={card.state === "cancelled" ? "You stopped this picture" : (card.error ?? "I couldn't make that picture. Try again or change the request.")}
        retrying={retrying}
        retryLabel="Try again"
        onRetry={() => { setRetrying(true); void picturesApi.again(card.id).then(() => query.refetch()).catch(() => undefined).finally(() => setRetrying(false)); }}
      />
    );
    return failure;
  }
  return null;
};

// VIDEO-GEN-06: a video the person asked for. The turn names the job (`TurnValue.video`); the card polls Home for it.
// One tool-call part, one shipped Element (the kit's VideoPlayer) per clip made in the turn: a progress card with an
// elapsed clock and Stop while it is made (about two minutes), then the clip with poster, controls, loop, Download,
// Share and Make another, or a plain failure line with Try again. Polling stops once nothing is being made.
const VIDEO_POLL_MS = 1_000;
const VIDEO_SETTLED = new Set(["done", "failed", "cancelled"]);

function useVideoCard(id: string | undefined) {
  return useQuery({
    queryKey: ["video", id],
    queryFn: ({ signal }) => videosApi.card(id!, signal),
    enabled: id !== undefined,
    refetchInterval: (q) => (q.state.status === "error" || (q.state.data && ("locked" in q.state.data ? !q.state.data.making : q.state.data.items.every((item) => VIDEO_SETTLED.has(item.state)))) ? false : VIDEO_POLL_MS),
  });
}

function videoStatusOf(item: VideoItem): "queued" | "generating" | "ready" | "failed" | "cancelled" {
  if (item.state === "done" && item.clip) return "ready";
  if (item.state === "queued") return "queued";
  if (item.state === "running") return "generating";
  if (item.state === "cancelled") return "cancelled";
  return "failed";
}

export const VideoToolRender: ToolCallMessagePartComponent<Record<string, never>, { id: string }> = ({ result }) => {
  const query = useVideoCard(result?.id);
  const navigate = useNavigate();
  const making = useMakingAvailability("video");
  const card = query.data;
  // The messaging copy is fetched when the clip is on the card, so Share can call the system share sheet inside the click
  // (a share call after an await loses the user gesture and Safari refuses it).
  const readyItem = card && !("locked" in card) ? card.items[card.items.length - 1] : undefined;
  const readyId = readyItem && videoStatusOf(readyItem) === "ready" ? readyItem.id : undefined;
  const prepared = useQuery({
    queryKey: ["video-messages", readyId],
    queryFn: ({ signal }) => prepareClip(videosApi.messagesUrl(readyId!), signal),
    enabled: readyId !== undefined,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
  });
  // ADULT-LOCK-06: the creator's "Remove lock" and "Lock" actions and the confirm dialog (a hook, so it is called before any early return).
  const refresh = () => { void query.refetch(); };
  const adultMark = useVideoAdultMark(readyItem ?? null, refresh);
  const [spatialBusy, setSpatialBusy] = useState(false);
  if (!result) return null;
  if (!card) return query.isError ? <ErrorState layout="inline" title={i18n._({ id: "I couldn't check on that video", message: "I couldn't check on that video" })} detail="Reload the chat to try again." retrying={false} /> : null;
  // ADULT-LOCK-02: a card with an adult-only clip while the page holds no unlock proof is the one lock tile (a creator marking a clip NSFW lands here too).
  if ("locked" in card) return <VideoPlayer locked making={card.making} />;
  // The newest clip of the turn is the one on show; earlier ones stay in the Library as files.
  const item = card.items[card.items.length - 1];
  if (!item) return null;
  const status = videoStatusOf(item);
  const clip = status === "ready" ? item.clip : null;
  const pendingActions = status === "queued" ? fitAskActions(item.fit_ask, refresh) : undefined;
  // SPATIAL-05: Spatial sound in the clip's More menu, for a person who may edit (an adult). Disabled with its reason when the clip has no sound or making is not ready.
  const spatial = clip && card.can_edit === true ? spatialActionItems({
    hasSound: clip.has_sound === true, makingReason: making.reason, busy: spatialBusy,
    onRun: (surround) => { setSpatialBusy(true); void videosApi.spatialSound(item.id, surround ? { surround: true } : {}).then(refresh).catch((error: unknown) => { notify.problem(errorLine(error, "The sound could not be changed. Try again in a minute.")); }).finally(() => setSpatialBusy(false)); },
  }) : [];
  // REFVIDEO-STEPS-01: a video made from pictures shows its two steps in the shipped job card (one place for its progress, with its own Stop); the sheet picture stays beside it.
  if (item.phases && (status === "queued" || status === "generating")) {
    const phases = item.phases;
    const current = Math.max(0, phases.findIndex((phase) => phase.state !== "done"));
    const active = phases[current];
    return <JobProgress title={i18n._({ id: "Making your video", message: "Making your video" })} stages={phases.map((phase, index) => ({ name: phase.name, weight: index === 0 ? 1 : 3 }))} stageIndex={current} stageProgress={(active?.waiting ? 0 : active?.percent ?? 0) / 100} eta={`Step ${current + 1} of ${phases.length}`} notes={referenceNotes(phases)} onCancel={() => { void videosApi.stop(item.id).then(refresh).catch(refresh); }} />;
  }
  const notice = [item.note, adultMark.stateLine].filter((line): line is string => Boolean(line)).join(" ");
  return (
    <VideoPlayer
      status={status}
      prompt={item.prompt}
      {...(clip ? { src: clip.url, poster: clip.poster_url, width: clip.width, height: clip.height } : {})}
      progress={item.percent}
      phaseLabel={item.label}
      {...(item.preview_url || item.sheets?.[0] ? { previewSrc: item.preview_url ?? item.sheets![0]! } : {})}
      {...(etaLabel(item.eta_seconds) ? { etaLabel: etaLabel(item.eta_seconds)! } : {})}
      queuePosition={item.position}
      startedAt={item.started_at}
      {...(item.sheets?.length ? {} : { hint: videoHint(item) })}
      {...(notice ? { notice } : {})}
      {...(pendingActions ? { pendingActions } : {})}
      {...(item.error ? { error: item.error } : {})}
      downloadName={prepared.data?.name ?? "video.mp4"}
      {...(spatial.length > 0 ? { actionItems: spatial, actionsInline: 2 + (card.can_make_another && status !== "failed" ? 1 : 0) } : {})}
      onStop={() => { void videosApi.stop(item.id).then(refresh).catch(refresh); }}
      onRetry={() => { void videosApi.another(item.id).then(refresh).catch(refresh); }}
      {...(clip ? {
        // Download saves the file a phone can text (a sound track, named after the prompt); the original stays one button away.
        onDownload: () => saveClip({ ...(prepared.data ? { blob: prepared.data.blob } : {}), url: videosApi.messagesUrl(item.id), name: prepared.data?.name ?? "video.mp4" }),
        onShare: () => { void shareClip({ prepared: prepared.data, title: item.prompt, nav: navigator, fallback: () => navigate(`/files?file=${encodeURIComponent(clip.file_id)}`) }); },
        // VIDEO-LTX-01: the on-the-fly choice, the same two words as pictures. A Quick video offers Detailed (with sound and speech); a Detailed one offers Quick. No model names.
        actions: [
          ...(item.switch_to && card.can_make_another ? [<TierSegment key="tier" label={i18n._({ id: "Quality", message: "Quality" })} value={item.quality === "detailed" ? "boost" : "standard"} tiers={[{ id: "standard", label: "Standard", hint: "No sound, up to 5 seconds, can start from a picture", ...(making.reason ? { disabledReason: making.reason } : {}) }, { id: "boost", label: "Boost", hint: "With sound and speech, up to 10 seconds", ...(making.reason ? { disabledReason: making.reason } : {}) }, ...(item.max_offered ? [{ id: "max" as const, label: "Max", hint: "The biggest model", confirm: "Max uses the whole computer. Other big jobs wait, and Home goes back to normal by itself when it is done. Continue?", ...(making.reason ? { disabledReason: making.reason } : {}) }] : [])]} onValueChange={(tier) => { void videosApi.another(item.id, tier === "standard" ? "quick" : "detailed", undefined, tier === "max" ? "max" : undefined).then(refresh).catch(refresh); }} />] : []),
          ...(card.can_make_another ? [<Button key="remix" type="button" variant="ghost" size="sm" disabled={making.disabled} title={making.reason ?? undefined} onClick={() => { void askRemix("video", item.prompt).then((words) => { if (words) void videosApi.another(item.id, undefined, words).then(refresh).catch(refresh); }); }}>{i18n._({ id: "Remix", message: "Remix" })}</Button>] : []),
          <Button key="original" type="button" variant="ghost" size="sm" onClick={() => saveClip({ url: clip.url, name: (prepared.data?.name ?? "video.mp4").replace(/\.mp4$/, "-original.mp4") })}>{i18n._({ id: "Download original", message: "Download original" })}</Button>,
          // VIDEO-LD-02: the same clip as a looping GIF, for a place that cannot play a video. The Stack makes it on request; nothing is kept.
          <Button key="gif" type="button" variant="ghost" size="sm" onClick={() => saveClip({ url: videosApi.animatedUrl(item.id, "gif"), name: (prepared.data?.name ?? "video.mp4").replace(/\.mp4$/, ".gif") })}>{i18n._({ id: "Save as GIF", message: "Save as GIF" })}</Button>,
          ...adultMark.actions,
          ...(adultMark.dialog ? [adultMark.dialog] : []),
        ],
      } : {})}
      // VIDEO-CHAT-01: the same word as the Create page's button row; the kit button already calls the same `another` (a new seed, same words and choices).
      copy={{ makeAnother: "Another take" }}
      {...(card.can_make_another && status !== "failed" ? { onMakeAnother: () => { void videosApi.another(item.id).then(refresh).catch(refresh); } } : {})}
    />
  );
};

/** REFVIDEO-STEPS-01: the notes of the shipped job card for a video from pictures: each of its two steps with its own progress and one plain sentence (including the wait while the computer is busy). */
function referenceNotes(phases: NonNullable<VideoItem["phases"]>): string[] {
  return phases.map((phase) => {
    if (phase.state === "done") return `${phase.name}: done`;
    if (phase.state === "waiting") return `${phase.name}: starts after the sheet`;
    return `${phase.name}, ${phase.waiting ? "waiting" : `${phase.percent}%`}. ${phase.line ?? ""}`.trim();
  });
}

/** REFVIDEO-STEPS-01: the reference sheet a video from pictures was made from, kept under its card (the sheet exists from the end of step 1). Nothing for any other video. */
export const VideoSheetToolRender: ToolCallMessagePartComponent<Record<string, never>, { id: string }> = ({ result }) => {
  const query = useVideoCard(result?.id);
  const card = query.data;
  const sheet = card && !("locked" in card) ? card.items[card.items.length - 1]?.sheets?.[0] : undefined;
  if (!sheet) return null;
  return <ImageGallery images={[{ id: "sheet", src: sheet, alt: i18n._({ id: "The reference sheet made from your pictures", message: "The reference sheet made from your pictures" }) }]} size="large" />;
};

/** The line under a video: which kind it is, in the words pictures use. */
function videoHint(item: { quality?: "quick" | "detailed"; clip: { has_sound?: boolean } | null }): string {
  if (item.quality === "detailed") return "Detailed: with sound and speech.";
  return "Quick: about 2 minutes, no sound. Ask for Detailed to add sound and speech.";
}
// MUSIC-GEN-04: chat and the Library viewer render the same Home song player.
const MUSIC_POLL_MS = 1_000;
const MUSIC_SETTLED = new Set(["done", "failed", "cancelled"]);

function useSongJobCard(id: string | undefined) {
  return useQuery({
    queryKey: ["music", id],
    queryFn: ({ signal }) => musicApi.card(id!, signal),
    enabled: id !== undefined,
    refetchInterval: (q) => (q.state.status === "error" || (q.state.data && MUSIC_SETTLED.has(q.state.data.state) && !(q.state.data.state === "done" && q.state.data.cover_pending)) ? false : MUSIC_POLL_MS),
  });
}

export const MusicToolRender: ToolCallMessagePartComponent<Record<string, never>, { id?: string; locked?: true }> = ({ result }) => {
  const query = useSongJobCard(result?.id);
  const navigate = useNavigate();
  const me = useContext(WakeWordPersonContext);
  const card = query.data ?? { id: result?.id ?? "", task: "text2music", state: "queued" as const, stage: null, stage_label: "", stages: [{ id: "queued", label: "Queued" }, { id: "model", label: "Loading" }, { id: "planning", label: "Planning" }, { id: "making", label: "Making" }, { id: "mixing", label: "Mixing" }, { id: "finishing", label: "Finishing" }], stage_index: 0, progress: 0, eta_seconds: null, position: null, error_line: null, cover_url: null, cover_versions: [], cover_pending: false, versions: [], current_id: null, length: "full" as const, quality: "quick" as const, boost_offered: false, cut: null, max_seconds: null, title: null, description: null, lyrics: null, timed_lyrics: null, duration_s: null, started_at: 0 };
  const reloadThread = useContext(ReloadMainThreadContext);
  const trackProps = useMusicTrackProps({ card, navigate, onRefresh: () => { void query.refetch(); }, onStemsStarted: reloadThread, onStop: () => { void musicApi.stop(card.id).then(() => query.refetch()).catch(() => query.refetch()); } });
  const byline = useSongByline(card, me ?? null);
  if (!result) return null;
  if (result.locked) return <LockTile shape="card" />;
  if (!query.data) return query.isError ? <ErrorState layout="inline" title={i18n._({ id: "I couldn't check on that song", message: "I couldn't check on that song" })} detail="Reload the chat to try again." retrying={false} /> : <MusicTrack status="queued" title={i18n._({ id: "Your song", message: "Your song" })} waitingForMemory copy={{ waitingForMemory: "Waiting its turn, your song starts when there is room" }} />;
  const isScore = query.data.task === "score";
  return <MusicTrack {...trackProps} {...(!isScore && byline ? { byline: <CreationHeader variant="byline" title="" {...byline} /> } : {})} />;
};
