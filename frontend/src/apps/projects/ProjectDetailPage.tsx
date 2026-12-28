// One project, from the hub's own records: where it lives, its sessions, its branches and the worktrees those sessions hold, with the hub's actions on each worktree.
// Rows open the session's chat through the old Code address, which the shell already redirects to the chat that holds the session.
import { i18n } from "@lingui/core";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { getIcon } from "@maipai/ui/src/icons";
import type { Roster } from "@/lib/api";
import { formatRelative } from "@/lib/time";
import { oldCodeAddressOf, useOpenCodeSession } from "@/lib/openCodeSession";
import { useTabItem } from "@/shell/tabIdentity";
import { refusal } from "./projectErrors";
import { projectsApi, type CleanupWire } from "./projectsApi";
import { type Project, useProjects } from "./projectsData";
import { sessionsLine, stateWords, worktreesLine } from "./projectWords";
import { stateBadgeProps } from "./StateBadge";
import { WorktreeRow } from "./WorktreeRow";

const BranchIcon = getIcon("git-branch");
const LaptopIcon = getIcon("laptop");
const BackIcon = getIcon("arrow-left");

const cleanupLine = (done: CleanupWire): string => {
  const removed = i18n._({ id: "{count, plural, one {Removed # finished worktree.} other {Removed # finished worktrees.}}", message: "{count, plural, one {Removed # finished worktree.} other {Removed # finished worktrees.}}", values: { count: done.removed.length } });
  return done.kept.length === 0 ? removed : `${removed} ${i18n._({ id: "Kept {count} that still hold work.", message: "Kept {count} that still hold work.", values: { count: done.kept.length } })}`;
};

function Branches({ project }: { project: Project }) {
  const branches = useQuery({ queryKey: ["projects", project.id, "branches"], queryFn: () => projectsApi.branches(project.id), enabled: project.kind === "repo", retry: false });
  if (project.kind !== "repo") return null;
  return (
    <section aria-labelledby="project-branches" className="flex flex-col gap-2">
      <h2 id="project-branches" className="text-section">{i18n._({ id: "Branches", message: "Branches" })}</h2>
      {branches.isError ? refusal(branches.error) : (branches.data ?? []).length === 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "No branches to show yet.", message: "No branches to show yet." })}</p>
        : <ul className="flex flex-col divide-y rounded-xl border">{(branches.data ?? []).map((branch) => (
          <li key={branch.name} className="flex flex-wrap items-center justify-between gap-2 p-3">
            <span className="flex min-w-0 items-center gap-2"><BranchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden /><code className="truncate text-supporting">{branch.name}</code>{branch.current ? <Badge variant="outline">{i18n._({ id: "Checked out", message: "Checked out" })}</Badge> : null}</span>
            <span className="text-supporting text-muted-foreground">{i18n._({ id: "{ahead} ahead, {behind} behind {base}", message: "{ahead} ahead, {behind} behind {base}", values: { ahead: branch.ahead, behind: branch.behind, base: project.baseBranch } })}</span>
          </li>))}</ul>}
    </section>
  );
}

export function ProjectDetailPage({ person: _person }: { person: Roster }) {
  const openSession = useOpenCodeSession();
  const { id = "" } = useParams();
  const client = useQueryClient();
  const { groups, loading, error, retry } = useProjects();
  const project = groups.flatMap((group) => group.projects).find((entry) => entry.id === id);
  useTabItem(project?.name ?? i18n._({ id: "Projects", message: "Projects" }));
  const cleanup = useMutation({ mutationFn: () => projectsApi.cleanup(id), onSuccess: () => client.invalidateQueries({ queryKey: ["projects"] }) });
  const back = <Button asChild variant="ghost" size="sm"><Link to="/projects"><BackIcon className="size-4" aria-hidden />{i18n._({ id: "All projects", message: "All projects" })}</Link></Button>;
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 pb-[calc(var(--phone-nav-offset)+1rem)] md:p-6">
      <div>{back}</div>
      <AsyncState
        data={loading ? undefined : project ?? null} error={error} isFetching={loading} onRetry={retry}
        errorMessage={i18n._({ id: "Home couldn't load your projects. Check that the hub is running, then try again.", message: "Home couldn't load your projects. Check that the hub is running, then try again." })}
        emptyIcon="folder" emptyText={i18n._({ id: "That project is not on this list.", message: "That project is not on this list." })}
        isEmpty={(data) => data === null}
      >
        {(found) => found && (<>
          <header className="flex flex-col gap-2">
            <h1 className="text-title">{found.name}</h1>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-supporting text-muted-foreground">
              <span className="flex items-center gap-1.5"><LaptopIcon className="size-3.5" aria-hidden />{found.computerName}</span>
              <span>{found.repo ?? i18n._({ id: "A folder with no repository", message: "A folder with no repository" })}</span>
              <span className="flex items-center gap-1.5"><BranchIcon className="size-3.5" aria-hidden />{found.baseBranch}</span>
            </div>
          </header>
          <section aria-labelledby="project-sessions" className="flex flex-col gap-2">
            <h2 id="project-sessions" className="text-section">{i18n._({ id: "Sessions", message: "Sessions" })} <span className="font-normal text-muted-foreground">{sessionsLine(found.sessions.length)}</span></h2>
            {found.sessions.length === 0
              ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "No sessions in this project yet. Start one from a chat and it appears here.", message: "No sessions in this project yet. Start one from a chat and it appears here." })}</p>
              : <ul className="flex flex-col divide-y rounded-xl border">{found.sessions.map((session) => (
                <li key={session.id}>
                  <Link to={oldCodeAddressOf(session.id)} onClick={(event) => { if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); openSession(session.id); }} className="flex flex-wrap items-center justify-between gap-2 p-3 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    <span className="flex min-w-0 flex-col"><span className="truncate text-row font-medium">{session.title}</span><span className="text-supporting text-muted-foreground">{formatRelative(session.lastActivityAt)}</span></span>
                    <Badge {...stateBadgeProps(session.state)}>{stateWords(session.state)}</Badge>
                  </Link>
                </li>))}</ul>}
          </section>
          <Branches project={found} />
          <section aria-labelledby="project-worktrees" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="project-worktrees" className="text-section">{i18n._({ id: "Worktrees", message: "Worktrees" })} <span className="font-normal text-muted-foreground">{worktreesLine(found.worktrees.length)}</span></h2>
              {found.worktrees.length > 0 ? <Button size="sm" variant="outline" disabled={cleanup.isPending} onClick={() => cleanup.mutate()}>{i18n._({ id: "Clean up", message: "Clean up" })}</Button> : null}
            </div>
            <p className="text-supporting text-muted-foreground">{i18n._({ id: "Each session works on its own branch in its own copy of the project.", message: "Each session works on its own branch in its own copy of the project." })}</p>
            {cleanup.data ? <p className="text-supporting" role="status">{cleanupLine(cleanup.data)}</p> : null}
            {refusal(cleanup.error)}
            {found.worktrees.length === 0
              ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "No worktrees yet.", message: "No worktrees yet." })}</p>
              : <ul className="flex flex-col divide-y rounded-xl border">{found.worktrees.map((tree) => <WorktreeRow key={tree.id} projectId={found.id} tree={tree} />)}</ul>}
          </section>
        </>)}
      </AsyncState>
    </div>
  );
}
