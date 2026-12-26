// Track F, the New screen (working direction): one quiet heading, and for a person with coding on a short "Pick up in a project" list of the projects on
// their computers. A person with coding off gets the heading alone: no project, computer or code word. The composer is track G's.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button } from "@maipai/ui/src/ui/button";
import { api } from "@/lib/api";
import { codeApi, type CodeEnvironment } from "./codeApi";

export interface ProjectRow { key: string; project: string; computer: string }

/** One row per project folder on a paired computer, at most five. A person with no computer folders has none (the list is then not drawn at all). */
export function projectRows(environments: readonly CodeEnvironment[]): ProjectRow[] {
  return environments.filter((e) => e.id.startsWith("computer:") && e.online !== false).flatMap((e) => (e.folders ?? []).map((project) => ({ key: `${e.id}/${project}`, project, computer: e.computer }))).slice(0, 5);
}

export function ProjectList({ rows, onPick }: { rows: readonly ProjectRow[]; onPick?: (row: ProjectRow) => void }) {
  if (rows.length === 0) return null;
  return <section data-slot="new-projects" aria-label={i18n._({ id: "Pick up in a project", message: "Pick up in a project" })} className="mx-auto mt-6 w-full max-w-xl text-body">
    <h3 className="mb-1 px-2 text-supporting text-muted-foreground">{i18n._({ id: "Pick up in a project", message: "Pick up in a project" })}</h3>
    <ul className="flex flex-col">{rows.map((row) => <li key={row.key}><Button type="button" variant="ghost" onClick={() => onPick?.(row)}><span className="font-mono">{row.project}</span><span className="font-mono text-supporting text-muted-foreground">{row.computer}</span></Button></li>)}</ul>
  </section>;
}

/** Below the composer on New. Asks the hub for the person's coding environments; a person without coding gets an error or an empty list and sees nothing. */
export function NewProjects() {
  const navigate = useNavigate();
  // Coding is a per-person capability: without it nothing is asked and nothing is drawn.
  const access = useQuery({ queryKey: ["coding-access-new"], queryFn: api.codingAccess, retry: false, staleTime: 60_000 });
  const environments = useQuery({ queryKey: ["code-environments"], queryFn: () => codeApi.environments(), enabled: access.data?.allowed === true, retry: false, staleTime: 60_000 });
  const rows = projectRows(environments.data?.environments ?? []);
  return <ProjectList rows={rows} onPick={() => navigate("/apps/code", { state: { codeNew: true } })} />;
}
