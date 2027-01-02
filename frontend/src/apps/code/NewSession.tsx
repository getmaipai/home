// CODE-APP-01, CODE-TIER-04, CODE-UI-02 and CODE-UI-04: the New session page, a quiet centred welcome on the kit's own Thread, so the composer is the one Chat and
// the session view use and cannot drift. The first message creates the session; a new session starts on the tier the person used last (the hub says which).
// Under the composer is ONE quiet line (the kit's centred composer footer): where it runs (a folder chip whose popover holds the folder browser, the uploads and,
// with a git connection, the repository), then the permission mode, then the level. A readiness problem is the whole sentence on its own line above it.
import { getPick, pickToCreateFields } from "@/shell/composer/composerPick";
import { useSelfEditConfirm } from "./useSelfEditConfirm";
import { ComputerNotice } from "./ComputerNotice";
import { i18n } from "@lingui/core";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { AssistantRuntimeProvider, useAui, useExternalStoreRuntime, type AppendMessage, type ThreadMessageLike } from "@assistant-ui/react";
import { type TierOptionDef } from "@maipai/ui/src/elements/tier-segment";
import { Thread } from "@maipai/ui/src/elements/thread.aui";
import { EmptyState, EmptyStateGreeting, EmptyStateSuggestion, EmptyStateSuggestions } from "@maipai/ui/src/elements/empty-state";
import { DraftRestore } from "@maipai/ui/src/elements/draft-restore";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { useComposerDraftRestore } from "@/apps/chat/composerDraftRestore";
import { Input } from "@maipai/ui/src/ui/input";
import { Select } from "@maipai/ui/src/primitives/Select";
import { THREAD_SLOTS } from "@/apps/chat/elementBindings";
import { restoreToComposer, withPastes } from "@/apps/chat/longPaste";
import { ChatComposerNotice } from "@/apps/chat/chatThreadSlots";
import { ChatComposerNoticeContext } from "@/apps/chat/chatThreadContexts";
import { OutHoldContext, OutHoldLine, useOutHold } from "@/shell/composer/useOutHold";
import { useCodeReadiness } from "./useCodeReadiness";
import { Stack } from "./layout";
import { codeApi, DEFAULT_ENVIRONMENT_ID, type CodeEnvironment, type CodeSession, type CodeTier } from "./codeApi";
import { startingChoicesFrom } from "./newSessionHere";
import { ProjectFolder } from "./ProjectFolder";
import { tierWord } from "./codeTranscript";
import { ModelWords, RunsOnFacts, codeComposerModes } from "./CodeThread";
import { CodeComposerContexts, codeErrorLine } from "./codeShared";
import { ChatShortcutReference, ChatShortcutRegistration } from "@/shell/pages/ChatShortcutReference";
import type { NewSessionLike } from "@/lib/newSessionLike";

export const CODE_TIERS_KEY = ["code-tiers"];
export const CODE_SESSIONS_KEY = ["code-sessions"];
/** CODE-UX-02 (N1): the coding environments this person may start a session in. */
export const CODE_ENVIRONMENTS_KEY = ["code-environments"];

/** CODE-UX-02 (N1): what an environment is called on the quiet line. Its computer joins the words only once the list holds more than one computer, so a single hub stays plain. */
export function environmentWords(environment: CodeEnvironment, others: readonly CodeEnvironment[]): string {
  return environment.name !== environment.computer && others.some((other) => other.computer !== environment.computer)
    ? i18n._({ id: "{name} on {computer}", message: "{name} on {computer}", values: { name: environment.name, computer: environment.computer } })
    : environment.name;
}

/** The kit's tier options for the tiers the hub offers (a tier left out is not drawn). */
export const TIER_ICONS: Record<CodeTier, string> = { standard: "gauge", boost: "zap", max: "brain" };
export const tierOptions = (tiers: readonly CodeTier[]): TierOptionDef[] => tiers.map((id) => ({ id, label: tierWord(id), icon: TIER_ICONS[id] }));

const ProblemContext = createContext("");
/** The folder chip's state, read by the composer footer's start slot (the kit draws the slot; this page owns the choice). */
const WhereContext = createContext<{ folder: string; setFolder: (rel: string) => void; label: string | undefined; repo: ReactNode; computer?: string | undefined; computerFolders?: string[] | undefined; computerFolder?: string; setComputerFolder?: (name: string) => void; modelName?: string | null | undefined; environments?: CodeEnvironment[]; environment?: string; setEnvironment?: (id: string) => void } | null>(null);
const WhereChip = () => {
  const where = useContext(WhereContext);
  if (!where) return null;
  const many = (where.environments?.length ?? 0) > 1;
  // CODE-UI-04: the folder, then the computer a new session runs on; no branch until the session has a workspace.
  // CODE-UX-02 (N1): with more than one environment the pick sits here too; with one the line stays as it is.
  return <span data-slot="code-where" className="inline-flex min-w-0 flex-wrap items-center gap-x-3">
      {where.computerFolders ? <Select aria-label={i18n._({ id: "Folder on that computer", message: "Folder on that computer" })} value={where.computerFolder ?? ""} onValueChange={(name) => where.setComputerFolder?.(name)} options={where.computerFolders} getLabel={(name) => name} />
        : <ProjectFolder value={where.folder} onChange={where.setFolder} label={where.label} extra={where.repo} />}
      {many && where.environments && where.setEnvironment ? <Select aria-label={i18n._({ id: "Environment", message: "Environment" })} value={where.environment ?? DEFAULT_ENVIRONMENT_ID} onValueChange={where.setEnvironment}
        options={where.environments.map((e) => e.id)} getLabel={(id) => { const e = where.environments?.find((x) => x.id === id); return e ? environmentWords(e, where.environments ?? []) : id; }} /> : null}
      <RunsOnFacts computer={where.computer} />
    </span>;
};
const ModelLead = () => { const where = useContext(WhereContext); return <ModelWords name={where?.modelName} />; };
const NO_MESSAGES: ThreadMessageLike[] = [];

/** Above the composer: the draft offer (Chat's), and why the start failed, in the kit's error line (the one Chat's error slot uses). */
const Problem = () => {
  const problem = useContext(ProblemContext);
  const draft = useComposerDraftRestore();
  return <>{draft ? <DraftRestore {...draft} /> : null}{problem ? <ErrorState title={problem} retrying={false} layout="inline" /> : null}</>;
};

const ideas = () => [
  { title: i18n._({ id: "Fix a failing test", message: "Fix a failing test" }), prompt: i18n._({ id: "Find the failing test, work out why it fails, and fix it.", message: "Find the failing test, work out why it fails, and fix it." }) },
  { title: i18n._({ id: "Explain this code", message: "Explain this code" }), prompt: i18n._({ id: "Walk me through how this project is laid out and where to start.", message: "Walk me through how this project is laid out and where to start." }) },
  { title: i18n._({ id: "Add a small feature", message: "Add a small feature" }), prompt: i18n._({ id: "Add a small feature: ", message: "Add a small feature: " }) },
];
/** A starting idea fills the composer; it never sends, so the person reads and edits it first. */
function StartingIdeas() {
  const aui = useAui();
  return <>
    <EmptyStateSuggestions data-slot="code-ideas">
      {ideas().map((idea, index) => <EmptyStateSuggestion key={idea.title} index={index} className="text-supporting" onClick={() => aui.composer().setText(idea.prompt)}>{idea.title}</EmptyStateSuggestion>)}
    </EmptyStateSuggestions>
  </>;
}

export function NewSession({ conversationId, onStarted, like }: { conversationId?: string; onStarted?: (sessionId: string) => void; like?: NewSessionLike } = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  // Opened as a dialog from the chat list (onStarted, no conversation) it always starts a NEW session: an open chat's address never turns it into a workspace for that chat.
  const chatWorkspace = conversationId ?? (onStarted ? null : new URLSearchParams(location.search).get("conversation"));
  // A session the page made before a later step failed: a retry carries on with it instead of making a second one.
  const madeSession = useRef<{ id: string; modeSet: boolean } | null>(null);
  const queryClient = useQueryClient();
  const readiness = useCodeReadiness();
  const tiers = useQuery({ queryKey: CODE_TIERS_KEY, queryFn: codeApi.tiers, retry: false });
  const environments = useQuery({ queryKey: CODE_ENVIRONMENTS_KEY, queryFn: codeApi.environments, retry: false });
  const [tier, setTier] = useState<CodeTier | null>(null);
  // CODE-UX-02 (N1): the environment a new session starts in. Nothing chosen means the default the hub names.
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const environmentOptions = environments.data?.environments ?? [];
  const environment = environmentId && environmentOptions.some((e) => e.id === environmentId) ? environmentId : environments.data?.default_id ?? DEFAULT_ENVIRONMENT_ID;
  const [mode, setMode] = useState<CodeSession["mode"]>("ask");
  // A paired computer's folders: the environment carries them only for a computer.
  const computerFolders = environmentOptions.find((e) => e.id === environment)?.folders;
  const [pickedComputerFolder, setComputerFolder] = useState("");
  const computerFolder = computerFolders?.includes(pickedComputerFolder) ? pickedComputerFolder : computerFolders?.[0] ?? "";
  const [problem, setProblem] = useState("");
  const connections = useQuery({ queryKey: ["git-connections"], queryFn: codeApi.connections, retry: false });
  const active = (connections.data?.connections ?? []).filter((c) => c.status === "active");
  const [connectionId, setConnectionId] = useState("none");
  const [fullName, setFullName] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  // H3: a projects folder chosen with the Folder chip. Picking one sets the repository choice aside; the session runs on that folder.
  const [folder, setFolder] = useState("");
  // W1-C (N2): ?like=<id> starts a new session with the same folder, branch, mode and level. The choices are applied once per navigation key, so a choice
  // the person already made is never overwritten.
  // Phase 3 port P3: the chat's dialog passes the same values as a prop (`like`), since it has no address of its own to carry them.
  const likeId = like?.sessionId ?? new URLSearchParams(location.search).get("like");
  const likeKey = like ? `dialog:${like.sessionId}:${like.mode ?? ""}:${like.folder ?? ""}:${like.environment ?? ""}` : location.key;
  const cachedSessions = queryClient.getQueryData<CodeSession[]>(CODE_SESSIONS_KEY);
  const listQuery = useQuery({ queryKey: CODE_SESSIONS_KEY, queryFn: codeApi.list, enabled: Boolean(likeId) && !cachedSessions, retry: false });
  const hereApplied = useRef<string | null>(null);
  useEffect(() => {
    if (!likeId || hereApplied.current === likeKey) return;
    const list = cachedSessions ?? listQuery.data;
    const source = list?.find((s) => s.id === likeId);
    if (!source || !connections.data) return;
    const choices = startingChoicesFrom(source, connections.data.connections);
    // CODE-UI-04: the small New session card carries its own picks (?mode=, ?folder=) over the source session's.
    const params = like ? new URLSearchParams([...(like.mode ? [["mode", like.mode]] : []), ...(like.folder !== undefined ? [["folder", like.folder]] : []), ...(like.environment ? [["env", like.environment]] : [])]) : new URLSearchParams(location.search);
    const pickedMode = params.get("mode");
    setMode(pickedMode === "ask" || pickedMode === "auto_edit" || pickedMode === "plan" || pickedMode === "measure_first" ? pickedMode : choices.mode);
    if (choices.tier) setTier(choices.tier);
    setConnectionId(choices.connectionId);
    setFullName(choices.fullName);
    setBaseBranch(choices.baseBranch);
    const pickedEnvironment = params.get("env");
    if (pickedEnvironment) setEnvironmentId(pickedEnvironment);
    setFolder(params.get("folder") ?? (source.repo.kind === "hub_folder" ? (source.repo.path ?? "").replace(/^projects\//, "") : ""));
    hereApplied.current = likeKey;
  }, [likeId, likeKey, cachedSessions, listQuery.data, connections.data]);
  const chosen = active.find((c) => c.id === connectionId);
  const repoOk = !chosen || /^[\w.-]+\/[\w.-]+$/.test(fullName.trim());
  const offered = tiers.data?.tiers ?? [];
  const value: CodeTier = tier && offered.includes(tier) ? tier : tiers.data?.last ?? "standard";

  // S1: in a chat workspace the New chat picker's worker, model and effort go out with the create call (coding-off people never hold a code pick).
  function pickedWorkerFields(): { worker?: string; modelId?: string; effort?: string } {
    const fields = pickToCreateFields(getPick());
    return { ...(fields.worker ? { worker: fields.worker } : {}), ...(fields.model_id ? { modelId: fields.model_id } : {}), ...(fields.effort ? { effort: fields.effort } : {}) };
  }

  async function start(message: string): Promise<boolean> {
    if (!message) return false;
    if (!repoOk) { setProblem(i18n._({ id: "Type the repository as owner/name, for example willow/thermostat, then send again.", message: "Type the repository as owner/name, for example willow/thermostat, then send again." })); return false; }
    // A run that works alone commits to its own branch, so it needs a folder or a repository to start from.
    if (mode === "unattended" && !folder && !chosen) { setProblem(i18n._({ id: "Works alone needs a folder or a repository for its branch. Pick one under the box, then send again.", message: "Works alone needs a folder or a repository for its branch. Pick one under the box, then send again." })); return false; }
    setProblem("");
    try {
      const repoChoice = computerFolders ? undefined : folder ? { kind: "hub_folder" as const, path: `projects/${folder}`, baseBranch: baseBranch.trim() || "main" }
          : chosen ? { kind: chosen.kind, connectionId: chosen.id, fullName: fullName.trim(), baseBranch: baseBranch.trim() || "main" } : undefined;
      if (chatWorkspace) {
        const created = await codeApi.createForConversation(chatWorkspace, { title: message.split("\n")[0]!.slice(0, 100), tier: value, repo: repoChoice, mode, allowed: mode === "auto_edit" || mode === "unattended", firstTask: message, ...pickedWorkerFields() });
        await queryClient.invalidateQueries({ queryKey: CODE_SESSIONS_KEY });
        if (onStarted) onStarted(created.coding_session_id);
        else window.dispatchEvent(new CustomEvent("maipai:chat-workspace-created", { detail: { conversationId: chatWorkspace, sessionId: created.coding_session_id } }));
        return true;
      }
      if (!madeSession.current) {
        const made = await codeApi.create(message.split("\n")[0]!.slice(0, 100), value,
          repoChoice,
          environment, computerFolders ? computerFolder : undefined, pickedWorkerFields(), mode === "unattended" ? mode : undefined);
        madeSession.current = { id: made.id, modeSet: false };
      }
      const session = { id: madeSession.current.id };
      try {
        if (mode !== "ask" && mode !== "unattended" && !madeSession.current.modeSet) { await codeApi.setMode(session.id, mode, mode === "auto_edit"); madeSession.current.modeSet = true; }
        await codeApi.send(session.id, message);
      } catch (error) {
        setProblem(codeErrorLine(error, i18n._({ id: "The session was made but its first message did not go. Send again to continue.", message: "The session was made but its first message did not go. Send again to continue." })));
        return false;
      }
      madeSession.current = null;
      await queryClient.invalidateQueries({ queryKey: CODE_SESSIONS_KEY });
      // From the chat list the session opens in its own chat (the caller knows how); the page's own start goes to the session screen.
      if (onStarted) onStarted(session.id); else navigate(`/apps/code/${session.id}`);
      return true;
    } catch (error) {
      setProblem(codeErrorLine(error, i18n._({ id: "Could not start the session. Try again.", message: "Could not start the session. Try again." })));
      return false;
    }
  }
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: NO_MESSAGES,
    isRunning: false,
    convertMessage: (m) => m,
    onNew: async (message: AppendMessage) => {
      const text = withPastes(message.content.map((p) => (p.type === "text" ? p.text : "")).join("").trim(), message.attachments);
      // The composer clears on send; a failed start puts the words and pasted cards back so nothing is lost.
      if (!(await start(text)) && text) restoreToComposer(runtime.thread.composer, text);
    },
  });
  // PREP-49: a kept pick of a worker that is out of usage cannot be sent. Only a person with coding on can hold such a pick.
  const outHold = useOutHold(true);
  const confirmMode = useSelfEditConfirm(setMode);
  const composerModes = codeComposerModes({ unattended: !computerFolders && !pickedWorkerFields().worker, mode, onMode: confirmMode.pick, tier: value, tiers: offered.length > 0 ? offered : ["standard"], onTier: setTier });

  const repo = active.length > 0 ? <Stack data-slot="code-repo" gap="tight">
      <Select aria-label={i18n._({ id: "Repository", message: "Repository" })} value={connectionId} onValueChange={setConnectionId} options={["none", ...active.map((c) => c.id)]}
        getLabel={(id) => { const c = active.find((x) => x.id === id); return c ? i18n._({ id: "{kind}: {account}", message: "{kind}: {account}", values: { kind: c.kind === "github" ? i18n._({ id: "GitHub", message: "GitHub" }) : i18n._({ id: "Gitea", message: "Gitea" }), account: c.account } }) : i18n._({ id: "No repository", message: "No repository" }); }} />
      {chosen ? <>
        <Input value={fullName} onChange={(event) => { setFullName(event.target.value); setProblem(""); }} aria-label={i18n._({ id: "Repository name, for example owner/name", message: "Repository name, for example owner/name" })} placeholder={i18n._({ id: "owner/name", message: "owner/name" })} aria-invalid={fullName !== "" && !repoOk} />
        <Input value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)} aria-label={i18n._({ id: "Starting branch", message: "Starting branch" })} placeholder={i18n._({ id: "main", message: "main" })} />
      </> : null}
    </Stack> : null;
  const where = { folder, setFolder: (rel: string) => { setFolder(rel); if (rel) setConnectionId("none"); }, label: chosen && fullName.trim() ? fullName.trim() : undefined, repo, computer: computerFolders ? environmentOptions.find((e) => e.id === environment)?.computer : readiness.computer, computerFolders, computerFolder, setComputerFolder, modelName: readiness.modelName, environments: environmentOptions, environment, setEnvironment: setEnvironmentId };
  const choices = <Stack data-slot="code-choices" className="items-center"><StartingIdeas /></Stack>;
  const welcome = <>
    <EmptyState><EmptyStateGreeting size="lg" className="text-title">{i18n._({ id: "What should we build?", message: "What should we build?" })}</EmptyStateGreeting></EmptyState>
    {/* The same room between the heading and the composer as Chat's welcome. */}
    <div aria-hidden className="h-8" />
    {computerFolders ? <ComputerNotice level={environmentOptions.find((e) => e.id === environment)?.level} /> : null}
  </>;
  // Each click of New session is a new navigation key: the Thread remounts empty and takes focus again.
  return <>
    {confirmMode.dialog}
    <AssistantRuntimeProvider runtime={runtime} key={location.key}>
      <OutHoldContext.Provider value={outHold}>
      <ChatComposerNoticeContext.Provider value={readiness.notice}>
      <ProblemContext.Provider value={problem}>
      <WhereContext.Provider value={where}>
        <CodeComposerContexts draftId="code-new">
        <ChatShortcutRegistration onNew={() => { if (!onStarted) navigate("/apps/code"); }} /><ChatShortcutReference scope="page" newLabel={i18n._({ id: "New session", message: "New session" })} />
        <Thread tourId="code.new" composerTourId="code.new-composer" components={{ composerPasteCard: THREAD_SLOTS.composerPasteCard, composerDensity: THREAD_SLOTS.composerDensity, WelcomeContent: welcome, BelowComposerContent: choices, ComposerQueue: Problem, ComposerNotice: ChatComposerNotice, ComposerFooterStart: WhereChip, ComposerFooterLead: ModelLead, composerNoticeLayout: "wrap" as const, composerPlaceholder: i18n._({ id: "Describe the task, for example: fix the failing test in the thermostat code.", message: "Describe the task, for example: fix the failing test in the thermostat code." }), composerModes, sendHeld: Boolean(outHold), ComposerHoldLine: OutHoldLine }} />
        </CodeComposerContexts>
      </WhereContext.Provider>
      </ProblemContext.Provider>
      </ChatComposerNoticeContext.Provider>
      </OutHoldContext.Provider>
    </AssistantRuntimeProvider>
  </>;
}
