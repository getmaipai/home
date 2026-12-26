// J-ui: the Projects page. A project is a folder or repository on a named computer; the page lists them grouped by computer with the repository,
// base branch, how many worktrees sessions hold, how many sessions, and when the project was last used. Kit Cards in a grid (the dashboard list
// pattern), one kit Dialog for add or clone (AddProjectDialog), kit AsyncState for loading, error and empty.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/ui/card";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { getIcon } from "@maipai/ui/src/icons";
import type { Roster } from "@/lib/api";
import { formatRelative } from "@/lib/time";
import { useTabItem } from "@/shell/tabIdentity";
import { Dialog, DialogContent } from "@maipai/ui/src/ui/dialog";
import { AddProjectForm } from "./AddProjectForm";
import { type ComputerGroup, type Project, useProjects } from "./projectsData";
import { projectsLine, sessionsLine, worktreesLine } from "./projectWords";

const BranchIcon = getIcon("git-branch");
const FolderIcon = getIcon("folder");
const LaptopIcon = getIcon("laptop");
const ClockIcon = getIcon("clock");
const PlusIcon = getIcon("plus");

export function ProjectEntry({ project }: { project: Project }) {
  const waiting = project.sessions.filter((session) => session.state === "needs_you").length;
  const last = formatRelative(project.lastActivityAt);
  return (
    <Link to={`/projects/${encodeURIComponent(project.id)}`} className="block rounded-xl focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <Card>
        <CardHeader>
          <CardTitle><span className="flex items-center gap-2"><FolderIcon className="size-4 shrink-0" aria-hidden />{project.name}</span></CardTitle>
          <CardDescription>{project.repo ?? i18n._({ id: "A folder with no repository", message: "A folder with no repository" })}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-2 text-supporting text-muted-foreground">
          <span className="flex items-center gap-1.5"><BranchIcon className="size-3.5 shrink-0" aria-hidden />{project.baseBranch}</span>
          <span>{worktreesLine(project.worktrees.length)} · {sessionsLine(project.sessions.length)}</span>
          <span className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5"><ClockIcon className="size-3.5 shrink-0" aria-hidden />{last || i18n._({ id: "Not used yet", message: "Not used yet" })}</span>
            {waiting > 0 ? <Badge variant="secondary" tone="warning">{i18n._({ id: "Needs you", message: "Needs you" })}</Badge> : null}
            {project.pending ? <Badge variant="outline">{i18n._({ id: "Not connected yet", message: "Not connected yet" })}</Badge> : null}
          </span>
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

function ComputerSection({ group }: { group: ComputerGroup }) {
  const title = `projects-${group.id}`;
  return (
    <section aria-labelledby={title} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <LaptopIcon className="size-4 text-muted-foreground" aria-hidden />
        <h2 id={title} className="text-section">{group.name}</h2>
        <Badge variant="outline">{group.online ? i18n._({ id: "Online", message: "Online" }) : i18n._({ id: "Offline", message: "Offline" })}</Badge>
        <span className="text-supporting text-muted-foreground">{projectsLine(group.projects.length)}</span>
      </div>
      {group.projects.length === 0
        ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "No projects on this computer yet. Add a folder or clone a repository.", message: "No projects on this computer yet. Add a folder or clone a repository." })}</p>
        : <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{group.projects.map((project) => <ProjectEntry key={project.id} project={project} />)}</div>}
    </section>
  );
}

export function ProjectsPage({ person: _person }: { person: Roster }) {
  useTabItem(i18n._({ id: "Projects", message: "Projects" }));
  const { groups, computers, loading, error, retry } = useProjects();
  const [adding, setAdding] = useState(false);
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-title">{i18n._({ id: "Projects", message: "Projects" })}</h1>
        <Button onClick={() => setAdding(true)} disabled={computers.length === 0}><PlusIcon className="size-4" aria-hidden />{i18n._({ id: "Add project", message: "Add project" })}</Button>
      </div>
      <AsyncState
        data={loading ? undefined : groups} error={error} isFetching={loading} onRetry={retry}
        errorMessage={i18n._({ id: "Home couldn't load your projects. Check that the hub is running, then try again.", message: "Home couldn't load your projects. Check that the hub is running, then try again." })}
        emptyIcon="folder" emptyText={i18n._({ id: "No computer is paired for coding yet. Pair one in Settings, then add a project here.", message: "No computer is paired for coding yet. Pair one in Settings, then add a project here." })}
        isEmpty={(data) => data.length === 0}
      >
        {(data) => <div className="flex flex-col gap-8">{data.map((group) => <ComputerSection key={group.id} group={group} />)}</div>}
      </AsyncState>
      <Dialog open={adding} onOpenChange={setAdding}><DialogContent><AddProjectForm onDone={() => setAdding(false)} computers={computers} /></DialogContent></Dialog>
    </div>
  );
}
