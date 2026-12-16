// H3: the Folder chip on the New session page. It picks one of the household's projects folders with the kit's FolderPicker, or uploads a folder or one
// .zip / .tar.gz archive into a new subfolder. The hub owns every rule (backend/src/routes/codingImport.ts); this only draws and carries the relative path.
import { i18n } from "@lingui/core";
import { useRef, useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { FolderPicker, type FolderPickerCopy } from "@maipai/ui/src/primitives/FolderPicker";
import { Stack } from "./layout";
import { codeApi, type CodeProjectBrowse } from "./codeApi";
import { codeErrorLine } from "./codeShared";

/** A folder under another: "" is the projects folder itself. */
const join = (base: string, name: string): string => (base ? `${base}/${name}` : name);
const parentOf = (path: string): string => { const parts = path.split("/").filter(Boolean); parts.pop(); return parts.join("/"); };
const lastPart = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;
/** An archive's own name without its extension: thermostat.tar.gz names the folder thermostat. */
const stemOf = (name: string): string => name.replace(/\.tar\.gz$/i, "").replace(/\.(zip|tar)$/i, "") || name;
const browseFailed = () => i18n._({ id: "Home couldn't open that folder. Go up a level or pick another folder, then try again.", message: "Home couldn't open that folder. Go up a level or pick another folder, then try again." });

const pickerCopy = (): FolderPickerCopy => ({
  title: i18n._({ id: "My projects", message: "My projects" }),
  upLabel: i18n._({ id: "Up one level", message: "Up one level" }),
  chooseLabel: i18n._({ id: "Use this folder", message: "Use this folder" }),
  newFolderLabel: i18n._({ id: "New folder", message: "New folder" }),
  newFolderNameLabel: i18n._({ id: "Name for the new folder", message: "Name for the new folder" }),
  createLabel: i18n._({ id: "Create folder", message: "Create folder" }),
  cancelLabel: i18n._({ id: "Cancel", message: "Cancel" }),
  emptyText: i18n._({ id: "There are no folders in here yet. Use this folder, upload one below, or make a new one.", message: "There are no folders in here yet. Use this folder, upload one below, or make a new one." }),
  errorText: browseFailed(),
  retryLabel: i18n._({ id: "Try again", message: "Try again" }),
  loadingLabel: i18n._({ id: "Loading folders", message: "Loading folders" }),
  freeSpaceLabel: (formatted) => i18n._({ id: "{formatted} free on this drive", message: "{formatted} free on this drive", values: { formatted } }),
});

const listingOf = (browse: CodeProjectBrowse) => ({
  path: browse.path,
  parent: browse.path === "" ? null : parentOf(browse.path),
  rows: browse.folders.map((folder) => ({ name: folder.name, path: join(browse.path, folder.name), writable: true })),
});

export function ProjectFolder({ value, onChange }: { value: string; onChange: (rel: string) => void }) {
  const folderInput = useRef<HTMLInputElement>(null);
  const archiveInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<CodeProjectBrowse | undefined>(undefined);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function load(path: string) {
    setLoading(true); setError("");
    try { setListing(await codeApi.browseProjects(path)); }
    catch (reason) { setListing(undefined); setError(codeErrorLine(reason, browseFailed())); }
    finally { setLoading(false); }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) void load(value);
  }

  function choose(rel: string) {
    onChange(rel);
    setOpen(false);
  }

  async function uploadFolder(files: FileList) {
    const picked = Array.from(files);
    if (picked.length === 0) return;
    // A folder input hands over paths such as "thermostat/src/a.ts"; the first part is the folder being uploaded.
    const parts = picked.map((file) => ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name).split("/").filter(Boolean));
    const root = parts.every((entry) => entry[0] === parts[0]![0]) ? parts[0]![0]! : lastPart(value || ".");
    setLoading(true); setError("");
    try {
      const landed = await codeApi.uploadProject(root, { files: picked });
      choose(landed.path.replace(/^projects\//, ""));
    } catch (reason) { setError(codeErrorLine(reason, i18n._({ id: "The upload did not land. Try again.", message: "The upload did not land. Try again." }))); }
    finally { setLoading(false); }
  }

  async function uploadArchive(file: File) {
    setLoading(true); setError("");
    try {
      const landed = await codeApi.uploadProject(stemOf(file.name), { archive: file });
      choose(landed.path.replace(/^projects\//, ""));
    } catch (reason) { setError(codeErrorLine(reason, i18n._({ id: "The upload did not land. Try again.", message: "The upload did not land. Try again." }))); }
    finally { setLoading(false); }
  }

  return <Stack data-slot="code-project-folder" className="w-full items-center">
    <Stack row className="flex-wrap items-center justify-center" gap="tight">
      <Button type="button" variant="secondary" onClick={toggle} aria-expanded={open}>
        {i18n._({ id: "Folder", message: "Folder" })}
        {value ? <span className="break-all font-mono text-body">{lastPart(value)}</span> : null}
      </Button>
      {value ? <Button type="button" variant="ghost" onClick={() => onChange("")}>{i18n._({ id: "Clear folder", message: "Clear folder" })}</Button> : null}
    </Stack>
    {open ? <>
      <FolderPicker
        listing={listing ? listingOf(listing) : undefined}
        copy={pickerCopy()}
        loading={loading}
        error={error !== ""}
        onRetry={() => void load(listing?.path ?? value)}
        onOpen={(path) => void load(path.replace(/^\/+/, ""))}
        onUp={() => { if (listing && listing.path !== "") void load(parentOf(listing.path)); }}
        onChoose={(path) => choose(path)}
        // The hub makes a folder only from an upload, so say that rather than pick a folder that is not there.
        onCreate={() => setError(i18n._({ id: "To add a project, upload a folder or an archive below.", message: "To add a project, upload a folder or an archive below." }))}
        // At the root there is no folder of your own to pick yet: step into one first.
        chooseDisabled={loading || listing?.path === ""}
      />
      <Stack row className="flex-wrap items-center justify-center" gap="tight">
        {/* The native file control cannot be styled, so a kit button opens a hidden one. */}
        <Button variant="outline" onClick={() => folderInput.current?.click()}>{i18n._({ id: "Upload a folder", message: "Upload a folder" })}</Button>
        <Button variant="outline" onClick={() => archiveInput.current?.click()}>{i18n._({ id: "Upload an archive", message: "Upload an archive" })}</Button>
        {/* The folder picker attribute is not in React's input types yet; the spread keeps it on the element. */}
        <Input ref={folderInput} type="file" hidden aria-label={i18n._({ id: "Upload a folder", message: "Upload a folder" })} multiple {...{ webkitdirectory: "" }} onChange={(event) => { if (event.target.files) void uploadFolder(event.target.files); }} />
        <Input ref={archiveInput} type="file" hidden aria-label={i18n._({ id: "Upload an archive", message: "Upload an archive" })} accept=".zip,.tar.gz" onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadArchive(file); }} />
      </Stack>
      {error ? <p role="alert" className="text-supporting">{error}</p> : null}
    </> : null}
  </Stack>;
}