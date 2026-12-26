// The add or clone form (drawn inside the page's Dialog). Adding a folder registers one that already sits in the person's projects folder on this hub (and can start version
// history in it); cloning copies a repository from a git host the person connected in Settings. The hub does the work and says why when it cannot.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@maipai/ui/src/ui/tabs";
import { refusal } from "./projectErrors";
import { projectsApi } from "./projectsApi";
import { PROJECTS_KEY } from "./projectsData";

type Kind = "folder" | "clone";

export function AddProjectForm({ onDone }: { onDone: () => void }) {
  const client = useQueryClient();
  const [kind, setKind] = useState<Kind>("folder");
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [init, setInit] = useState(false);
  const [repoUrl, setRepoUrl] = useState("");
  const [cloneName, setCloneName] = useState("");
  const ready = kind === "folder" ? folder.trim() !== "" : repoUrl.trim() !== "";

  const save = useMutation({
    mutationFn: () => kind === "folder"
      ? projectsApi.add({ path: folder.trim(), ...(name.trim() ? { name: name.trim() } : {}), ...(init ? { init: true } : {}) })
      : projectsApi.clone({ url: repoUrl.trim(), ...(cloneName.trim() ? { name: cloneName.trim() } : {}) }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: PROJECTS_KEY }); onDone(); },
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>{i18n._({ id: "Add a project", message: "Add a project" })}</DialogTitle>
        <DialogDescription>{i18n._({ id: "A project is a folder or repository in your projects folder on this hub. Sessions work in their own copy of it, so your files stay as they are until you commit a change.", message: "A project is a folder or repository in your projects folder on this hub. Sessions work in their own copy of it, so your files stay as they are until you commit a change." })}</DialogDescription>
      </DialogHeader>
      <Tabs value={kind} onValueChange={(value) => { setKind(value as Kind); save.reset(); }}>
        <TabsList>
          <TabsTrigger value="folder">{i18n._({ id: "Add a folder", message: "Add a folder" })}</TabsTrigger>
          <TabsTrigger value="clone">{i18n._({ id: "Clone a repository", message: "Clone a repository" })}</TabsTrigger>
        </TabsList>
        <TabsContent value="folder"><div className="flex flex-col gap-4 pt-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="project-folder">{i18n._({ id: "Folder in your projects folder", message: "Folder in your projects folder" })}</Label>
            <Input id="project-folder" value={folder} onChange={(event) => setFolder(event.target.value)} placeholder={i18n._({ id: "garden-log", message: "garden-log" })} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="project-name">{i18n._({ id: "Project name (optional)", message: "Project name (optional)" })}</Label>
            <Input id="project-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={folder.trim().split("/").pop() || "garden-log"} />
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="project-init" checked={init} onCheckedChange={(value) => setInit(value === true)} />
            <Label htmlFor="project-init">{i18n._({ id: "Start version history if the folder has none", message: "Start version history if the folder has none" })}</Label>
          </div>
        </div></TabsContent>
        <TabsContent value="clone"><div className="flex flex-col gap-4 pt-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="project-repo">{i18n._({ id: "Repository address", message: "Repository address" })}</Label>
            <Input id="project-repo" value={repoUrl} onChange={(event) => setRepoUrl(event.target.value)} placeholder={i18n._({ id: "https://github.com/example/garden-log.git", message: "https://github.com/example/garden-log.git" })} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="project-clone-name">{i18n._({ id: "Folder name (optional)", message: "Folder name (optional)" })}</Label>
            <Input id="project-clone-name" value={cloneName} onChange={(event) => setCloneName(event.target.value)} placeholder={repoUrl.trim().replace(/\.git$/, "").split("/").filter(Boolean).pop() || "garden-log"} />
          </div>
        </div></TabsContent>
      </Tabs>
      {refusal(save.error)}
      <DialogFooter>
        <Button variant="ghost" onClick={onDone}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
        <Button onClick={() => save.mutate()} disabled={!ready || save.isPending}>{kind === "folder" ? i18n._({ id: "Add folder", message: "Add folder" }) : i18n._({ id: "Clone project", message: "Clone project" })}</Button>
      </DialogFooter>
    </>
  );
}
