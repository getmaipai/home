// J-ui: the add or clone form (drawn inside the page's Dialog): add a folder or clone a repository onto a paired computer. UI only: submitting records the project as "not connected yet" in this tab
// (projectsData.addProject); the hub and the computer do the real work in Phase 2.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@maipai/ui/src/ui/tabs";
import { addProject, type AddProjectInput } from "./projectsData";

interface Computer { id: string; name: string; online: boolean }
const repoStem = (url: string): string => url.trim().replace(/\.git$/, "").split("/").filter(Boolean).pop() ?? "";

export function AddProjectForm({ onDone, computers }: { onDone: () => void; computers: Computer[] }) {
  const [kind, setKind] = useState<AddProjectInput["kind"]>("folder");
  const [computerId, setComputerId] = useState("");
  const [folder, setFolder] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [branch, setBranch] = useState("");
  const [cloneName, setCloneName] = useState("");
  const chosen = computerId || computers[0]?.id || "";
  const name = (kind === "folder" ? folder : cloneName || repoStem(repoUrl)).trim();
  const ready = chosen !== "" && name !== "" && (kind === "folder" || repoUrl.trim() !== "");

  function submit() {
    if (!ready) return;
    addProject({ computerId: chosen, kind, name, ...(kind === "clone" ? { repoUrl, branch } : {}) }, computers);
    setFolder(""); setRepoUrl(""); setBranch(""); setCloneName("");
    onDone();
  }

  const computerPicker = (
    <div className="flex flex-col gap-2">
      <Label htmlFor="project-computer">{i18n._({ id: "Computer", message: "Computer" })}</Label>
      <Select value={chosen} onValueChange={setComputerId}>
        <SelectTrigger id="project-computer"><SelectValue /></SelectTrigger>
        <SelectContent>{computers.map((computer) => <SelectItem key={computer.id} value={computer.id}>{computer.name}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );

  return (
    <>
        <DialogHeader>
          <DialogTitle>{i18n._({ id: "Add a project", message: "Add a project" })}</DialogTitle>
          <DialogDescription>{i18n._({ id: "A project is a folder or repository on one of your computers. Sessions work in their own copy of it, so your files stay as they are until you apply a change.", message: "A project is a folder or repository on one of your computers. Sessions work in their own copy of it, so your files stay as they are until you apply a change." })}</DialogDescription>
        </DialogHeader>
        <Tabs value={kind} onValueChange={(value) => setKind(value as AddProjectInput["kind"])}>
          <TabsList>
            <TabsTrigger value="folder">{i18n._({ id: "Add a folder", message: "Add a folder" })}</TabsTrigger>
            <TabsTrigger value="clone">{i18n._({ id: "Clone a repository", message: "Clone a repository" })}</TabsTrigger>
          </TabsList>
          <TabsContent value="folder"><div className="flex flex-col gap-4 pt-4">
            {computerPicker}
            <div className="flex flex-col gap-2">
              <Label htmlFor="project-folder">{i18n._({ id: "Folder name", message: "Folder name" })}</Label>
              <Input id="project-folder" value={folder} onChange={(event) => setFolder(event.target.value)} placeholder={i18n._({ id: "garden-log", message: "garden-log" })} />
            </div>
          </div></TabsContent>
          <TabsContent value="clone"><div className="flex flex-col gap-4 pt-4">
            {computerPicker}
            <div className="flex flex-col gap-2">
              <Label htmlFor="project-repo">{i18n._({ id: "Repository address", message: "Repository address" })}</Label>
              <Input id="project-repo" value={repoUrl} onChange={(event) => setRepoUrl(event.target.value)} placeholder={i18n._({ id: "https://github.com/example/garden-log.git", message: "https://github.com/example/garden-log.git" })} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="project-clone-name">{i18n._({ id: "Folder name", message: "Folder name" })}</Label>
              <Input id="project-clone-name" value={cloneName} onChange={(event) => setCloneName(event.target.value)} placeholder={repoStem(repoUrl) || "garden-log"} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="project-branch">{i18n._({ id: "Branch", message: "Branch" })}</Label>
              <Input id="project-branch" value={branch} onChange={(event) => setBranch(event.target.value)} placeholder={i18n._({ id: "main", message: "main" })} />
            </div>
          </div></TabsContent>
        </Tabs>
        <DialogFooter>
          <Button variant="ghost" onClick={onDone}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
          <Button onClick={submit} disabled={!ready}>{kind === "folder" ? i18n._({ id: "Add folder", message: "Add folder" }) : i18n._({ id: "Clone project", message: "Clone project" })}</Button>
        </DialogFooter>
    </>
  );
}
