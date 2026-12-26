import { i18n } from "@lingui/core";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { PageHeaderTitle } from "@/shell/pageHeaderTitle";
import { Link, Navigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { ProjectSettingsDialog, type ProjectSettingsValue } from "@maipai/ui/src/elements/project-settings";
import { EmptyState, EmptyStateGreeting } from "@maipai/ui/src/elements/empty-state";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { formatRelative } from "@/lib/time";
import { useIsPhoneLayout } from "@maipai/ui/src/dashboard/layouts/full/FullLayout";
import { Page } from "@maipai/ui/src/primitives/Page";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@maipai/ui/src/ui/table";
import { ProjectMark } from "@maipai/ui/src/elements/project-mark";
import { getIcon } from "@maipai/ui/src/icons";
import { api, type ChatFolderView, type Roster } from "@/lib/api";
import { useIncognitoContext } from "@/shell/incognitoContext";
import { useTabItem } from "@/shell/tabIdentity";
import { useHeaderExtra } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderExtraContext";

const SearchIcon = getIcon("search");
const PinIcon = getIcon("pin");
const PlusIcon = getIcon("plus");
const EditIcon = getIcon("pencil");
let projectsCreateAllowed = false;
const projectsHeaderListeners = new Set<() => void>();
function publishProjectsCreateAllowed(value: boolean) {
  if (projectsCreateAllowed === value) return;
  projectsCreateAllowed = value;
  for (const listener of projectsHeaderListeners) listener();
}
function subscribeProjectsHeader(listener: () => void) { projectsHeaderListeners.add(listener); return () => projectsHeaderListeners.delete(listener); }
function projectsHeaderSnapshot() { return projectsCreateAllowed; }

export function ProjectsHeaderAction() {
  const canCreate = useSyncExternalStore(subscribeProjectsHeader, projectsHeaderSnapshot, projectsHeaderSnapshot);
  const phone = useIsPhoneLayout();
  if (!canCreate) return null;
  const create = () => window.dispatchEvent(new Event("maipai:projects-create"));
  // One header row at 320 and 375: the kit's icon button there (same name), the labelled button from the tablet width up.
  if (phone) return <><Button type="button" variant="ghost" size="icon-sm" aria-label={i18n._({ id: "Create", message: "Create" })} onClick={create}><PlusIcon aria-hidden /></Button></>;
  return <><Button type="button" onClick={create}><PlusIcon className="size-4" />{i18n._({ id: "Create", message: "Create" })}</Button></>;
}

const projectsQueryKey = (personId: string) => ["chat-projects", personId, "all", "updated"] as const;

type DialogState = { kind: "create" } | { kind: "edit"; project: ChatFolderView };
const emptyValue: ProjectSettingsValue = {
  name: "",
  icon: "folder",
  color: "neutral",
  description: "",
  instructions: "",
  memory_mode: "project_only",
};

/** The app's project index. The hub's access field controls every action;
 * the page only renders the kit table, ProjectMark, and settings Element. */
export function ProjectsPage({ person }: { person: Roster }) {
  useHeaderExtra(PageHeaderTitle, ProjectsHeaderAction);
  const { on: incognito } = useIncognitoContext();
  useTabItem(i18n._({ id: "Projects", message: "Projects" }));
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const queryKey = projectsQueryKey(person.id);
  const query = useQuery({
    queryKey,
    queryFn: () => api.chatFolders(undefined, { scope: "all", sort: "updated" }),
    enabled: !incognito,
  });
  const projects = useMemo(() => Array.isArray(query.data) ? query.data : [], [query.data]);
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    if (!term) return projects;
    return projects.filter((project) => `${project.name} ${project.description}`.toLocaleLowerCase().includes(term));
  }, [projects, search]);
  const canCreate = !incognito && person.role !== "child";
  useEffect(() => { publishProjectsCreateAllowed(canCreate); return () => publishProjectsCreateAllowed(false); }, [canCreate]);
  useEffect(() => {
    const create = () => { if (canCreate) setDialog({ kind: "create" }); };
    window.addEventListener("maipai:projects-create", create);
    return () => window.removeEventListener("maipai:projects-create", create);
  }, [canCreate]);
  const editingProject = dialog?.kind === "edit" ? dialog.project : null;
  const dialogValue = editingProject ? {
    name: editingProject.name,
    icon: editingProject.icon,
    color: editingProject.color,
    description: editingProject.description,
    instructions: editingProject.instructions,
    memory_mode: editingProject.memory_mode,
  } : emptyValue;

  const [pinProblem, setPinProblem] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const saveSettings = async (patch: Partial<ProjectSettingsValue>) => {
    setPinProblem("");
    if (dialog?.kind === "create") {
      try {
        await api.createChatProject({
          name: patch.name ?? emptyValue.name,
          icon: patch.icon ?? emptyValue.icon,
          color: patch.color ?? emptyValue.color,
          description: patch.description ?? emptyValue.description,
          instructions: patch.instructions ?? emptyValue.instructions,
        });
        await refresh();
      } catch (error) {
        setPinProblem(i18n._({ id: "Could not make that project. Try again.", message: "Could not make that project. Try again." }));
        throw error;
      }
      return;
    }
    if (!editingProject) return;
    try {
      await api.updateChatFolder(editingProject.id, patch);
      await refresh();
    } catch (error) {
      setPinProblem(i18n._({ id: "Could not save that project. Try again.", message: "Could not save that project. Try again." }));
      throw error;
    }
  };
  const deleteProject = editingProject?.access === "manage" ? async () => {
    setPinProblem("");
    try {
      await api.deleteChatFolder(editingProject.id);
      await refresh();
    } catch (error) {
      setPinProblem(i18n._({ id: "Could not delete that project. Try again.", message: "Could not delete that project. Try again." }));
      throw error;
    }
  } : undefined;

  if (incognito) return <Navigate to="/chat" replace />;

  return (
    <Page title={i18n._({ id: "Projects", message: "Projects" })} hideTitle>
      <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 py-4 sm:px-6">
        {pinProblem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={pinProblem} /> : null}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
          <div className="relative min-w-0 flex-1 sm:max-w-sm">
            <SearchIcon className="text-muted-foreground pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2" />
            <Input
              aria-label={i18n._({ id: "Search projects", message: "Search projects" })}
              placeholder={i18n._({ id: "Search projects", message: "Search projects" })}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        </div>

        {query.isError ? <AsyncState data={undefined} error onRetry={() => void query.refetch()} errorMessage={i18n._({ id: "Could not load projects. Try again.", message: "Could not load projects. Try again." })} loadingLabel={i18n._({ id: "Loading projects", message: "Loading projects" })}>{() => null}</AsyncState> : query.isLoading ? <AsyncState data={undefined} onRetry={() => void query.refetch()} loadingLabel={i18n._({ id: "Loading projects", message: "Loading projects" })}>{() => null}</AsyncState> : filtered.length === 0 ? (
          <EmptyState>
            <EmptyStateGreeting>{projects.length === 0 ? i18n._({ id: "No projects yet", message: "No projects yet" }) : i18n._({ id: "No matching projects", message: "No matching projects" })}</EmptyStateGreeting>
            {projects.length === 0 ? <p className="text-muted-foreground text-center">{i18n._({ id: "Projects keep related chats together.", message: "Projects keep related chats together." })}</p> : null}
          </EmptyState>
        ) : (
          <div className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{i18n._({ id: "Name", message: "Name" })}</TableHead>
                <TableHead>{i18n._({ id: "Updated", message: "Updated" })}</TableHead>
                <TableHead><span className="sr-only">{i18n._({ id: "Project actions", message: "Project actions" })}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((project) => {
                const canEdit = project.access === "manage" || project.access === "edit";
                const canPin = project.access === "manage";
                return (
                  <TableRow key={project.id} data-slot="projects-list-row">
                    <TableCell>
                      <Link to={`/chat/projects/${encodeURIComponent(project.id)}`} className="flex min-w-0 items-center gap-3">
                        <ProjectMark icon={project.icon} color={project.color} size="md" />
                        <span className="truncate">{project.name}</span>
                      </Link>
                    </TableCell>
                    <TableCell><span className="text-muted-foreground">{formatRelative(project.last_activity_at)}</span></TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        {canPin ? (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${project.pinned ? i18n._({ id: "Unpin", message: "Unpin" }) : i18n._({ id: "Pin", message: "Pin" })} ${project.name}`}
                            aria-pressed={project.pinned}
                            onClick={async () => {
                              try {
                                setPinProblem("");
                                await api.updateChatFolder(project.id, { pinned: !project.pinned });
                                await refresh();
                              } catch {
                                setPinProblem(i18n._({ id: "Could not update that project. Try again.", message: "Could not update that project. Try again." }));
                              }
                            }}
                          >
                            <PinIcon className="size-4" />
                          </Button>
                        ) : null}
                        {canEdit ? (
                          <Button variant="ghost" size="icon-sm" aria-label={i18n._({ id: "Edit {name}", message: "Edit {name}", values: { name: project.name } })} onClick={() => setDialog({ kind: "edit", project })}>
                            <EditIcon className="size-4" />
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          </div>
        )}
      </div>

      {dialog ? (
        <ProjectSettingsDialog
          open
          onOpenChange={(open) => { if (!open) setDialog(null); }}
          value={dialogValue}
          onSave={saveSettings}
          onDelete={deleteProject}
          memoryModes={[]}
          readOnly={dialog.kind === "edit" && dialog.project.access !== "manage" && dialog.project.access !== "edit"}
          labels={{ instructionsHelp: i18n._({ id: "These instructions shape answers in this project.", message: "These instructions shape answers in this project." }), confirmDelete: i18n._({ id: "Its chats stay.", message: "Its chats stay." }) }}
        />
      ) : null}
    </Page>
  );
}
