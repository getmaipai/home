// Track F, the New screen (working direction): one quiet heading, and for a person with coding on a short "Pick up in a project" list of the projects on
// their computers. A person with coding off gets the heading alone: no project, computer or code word. The composer is track G's.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button } from "@maipai/ui/src/ui/button";
import { api } from "@/lib/api";
import { getIcon } from "@maipai/ui/src/icons";
import { useProjects, type ComputerGroup } from "@/apps/projects/projectsData";
import type { CodeEnvironment } from "./codeApi";

export interface ProjectRow { key: string; project: string; computer: string; branch?: string }

/** One row per project folder on a paired computer, at most five. A person with no computer folders has none (the list is then not drawn at all). */
export function projectRows(environments: readonly CodeEnvironment[]): ProjectRow[] {
  return environments.filter((e) => e.id.startsWith("computer:") && e.online !== false).flatMap((e) => (e.folders ?? []).map((project) => ({ key: `${e.id}/${project}`, project, computer: e.computer }))).slice(0, 5);
}

const FolderGlyph = getIcon("folder");

export function ProjectList({ rows, onPick }: { rows: readonly ProjectRow[]; onPick?: (row: ProjectRow) => void }) {
  if (rows.length === 0) return null;
  return <section data-slot="new-projects" aria-label={i18n._({ id: "Pick up in a project", message: "Pick up in a project" })} className="mx-auto mt-8 w-full max-w-xl text-body">
    <h3 className="mb-1 px-2 text-supporting text-muted-foreground">{i18n._({ id: "Pick up in a project", message: "Pick up in a project" })}</h3>
    <ul className="flex flex-col">{rows.map((row) => <li key={row.key}><Button type="button" variant="ghost" className="w-full justify-start" onClick={() => onPick?.(row)}><FolderGlyph aria-hidden="true" className="size-4 text-muted-foreground" /><span className="font-mono font-medium">{row.project}</span><span className="ms-auto font-mono text-supporting text-muted-foreground">{row.computer}{row.branch ? ` \u00b7 ${row.branch}` : ""}</span></Button></li>)}</ul>
  </section>;
}

/** The three most recently used projects with the computer and the branch last worked on (Projects data; a project never used has its base branch). */
export function recentProjectRows(groups: readonly ComputerGroup[]): ProjectRow[] {
  return groups.filter((group) => group.online).flatMap((group) => group.projects.map((project) => ({ key: project.id, project: project.name, computer: group.name, branch: project.sessions[0]?.branch ?? project.baseBranch, at: project.lastActivityAt ?? "" })))
    .sort((a, b) => b.at.localeCompare(a.at) || a.project.localeCompare(b.project)).slice(0, 3).map(({ at: _at, ...row }) => row);
}

function ProjectsFromHub() {
  const navigate = useNavigate();
  const { groups } = useProjects();
  return <ProjectList rows={recentProjectRows(groups)} onPick={() => navigate("/apps/code", { state: { codeNew: true } })} />;
}

/** Below the composer on New. Asks the hub whether this person may code first; a person without coding asks for nothing and sees nothing. */
export function NewProjects() {
  const access = useQuery({ queryKey: ["coding-access-new"], queryFn: api.codingAccess, retry: false, staleTime: 60_000 });
  return access.data?.allowed === true ? <ProjectsFromHub /> : null;
}
