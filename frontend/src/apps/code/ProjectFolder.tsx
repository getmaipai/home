// H3 and CODE-UI-04: where a new session runs, as one quiet chip in the line under the composer. The chip opens a compact popover (the kit Popover) that holds
// the household's projects folders (the kit FolderPicker, compact), the two uploads (a folder, or one .zip / .tar.gz archive into a new subfolder) and, where
// a git connection exists, the repository choice. The hub owns every rule (backend/src/routes/codingImport.ts); this only draws and carries the relative path.
import { i18n } from "@lingui/core";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@maipai/ui/src/ui/popover";
import { Separator } from "@maipai/ui/src/ui/separator";
import { FolderPicker, type FolderPickerCopy } from "@maipai/ui/src/primitives/FolderPicker";
import { getIcon } from "@maipai/ui/src/icons";
import { Stack } from "./layout";
import { codeApi, type CodeProjectBrowse } from "./codeApi";
import { codeErrorLine } from "./codeShared";

/** A folder under another: "" is the projects folder itself. */
const join = (base: string, name: string): string => (base ? `${base}/${name}` : name);
const FolderIcon = getIcon("folder");
const ChevronIcon = getIcon("chevron-down");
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
  emptyText: i18n._({ id: "There are no folders in here yet. Use this folder, or upload one below.", message: "There are no folders in here yet. Use this folder, or upload one below." }),
  errorText: browseFailed(),
  retryLabel: i18n._({ id: "Try again", message: "Try again" }),
  loadingLabel: i18n._({ id: "Loading folders", message: "Loading folders" }),
  freeSpaceLabel: (formatted) => i18n._({ id: "{formatted} free on this drive", message: "{formatted} free on this drive", values: { formatted } }),
});

/** A hub answer missing a field reads as an empty projects folder rather than breaking the popover. */
const listingOf = (browse: CodeProjectBrowse) => {
  const path = browse.path ?? "";
  return { path, parent: path === "" ? null : parentOf(path), rows: (browse.folders ?? []).map((folder) => ({ name: folder.name, path: join(path, folder.name), writable: true })) };
};

/** `label` names what the session runs on when no folder is picked (a repository); `extra` is drawn first in the popover (the repository choice). */
export function ProjectFolder({ value, onChange, label, extra }: { value: string; onChange: (rel: string) => void; label?: string; extra?: ReactNode }) {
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

  function toggle(next: boolean) {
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

  // The page lays the chip out in the footer line; the popover is the kit's, drawn as it ships.
  return <Stack row gap="none" data-slot="code-where" className="items-center">
    <Popover open={open} onOpenChange={toggle}>
    <PopoverTrigger asChild>
      <Button type="button" variant="ghost" size="xs" data-slot="code-project-folder" aria-expanded={open}>
        <FolderIcon aria-hidden />
        {value ? lastPart(value) : label ?? i18n._({ id: "Folder", message: "Folder" })}
        <ChevronIcon aria-hidden />
      </Button>
    </PopoverTrigger>
    {/* Focus moves into the popover without scrolling the page shell behind it. */}
    <PopoverContent align="center" side="top" sideOffset={8} width="auto" onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true }); }}>
      <Stack data-slot="code-project-folder-panel" className="w-80 max-w-[calc(100vw-2rem)]">
        <PopoverHeader>
          <PopoverTitle>{i18n._({ id: "Where this session runs", message: "Where this session runs" })}</PopoverTitle>
          <PopoverDescription>{i18n._({ id: "Pick a projects folder on this hub, or upload one.", message: "Pick a projects folder on this hub, or upload one." })}</PopoverDescription>
        </PopoverHeader>
        {extra ? <>{extra}<Separator /></> : null}
        <FolderPicker
          density="compact"
          listing={listing ? listingOf(listing) : undefined}
          copy={pickerCopy()}
          loading={loading}
          error={error !== "" && listing === undefined}
          onRetry={() => void load(listing?.path ?? value)}
          onOpen={(path) => void load(path.replace(/^\/+/, ""))}
          onUp={() => { if (listing && listing.path !== "") void load(parentOf(listing.path)); }}
          onChoose={(path) => choose(path)}
          // At the root there is no folder of your own to pick yet: step into one first.
          chooseDisabled={loading || listing?.path === ""}
        />
        <Stack row className="flex-wrap items-center" gap="tight">
          {/* The native file control cannot be styled, so a kit button opens a hidden one. */}
          <Button type="button" variant="ghost" size="sm" onClick={() => folderInput.current?.click()}>{i18n._({ id: "Upload a folder", message: "Upload a folder" })}</Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => archiveInput.current?.click()}>{i18n._({ id: "Upload an archive", message: "Upload an archive" })}</Button>
          {value ? <Button type="button" variant="ghost" size="sm" onClick={() => { onChange(""); setOpen(false); }}>{i18n._({ id: "Clear folder", message: "Clear folder" })}</Button> : null}
          {/* The folder picker attribute is not in React's input types yet; the spread keeps it on the element. */}
          <Input ref={folderInput} type="file" hidden aria-label={i18n._({ id: "Upload a folder", message: "Upload a folder" })} multiple {...{ webkitdirectory: "" }} onChange={(event) => { if (event.target.files) void uploadFolder(event.target.files); }} />
          <Input ref={archiveInput} type="file" hidden aria-label={i18n._({ id: "Upload an archive", message: "Upload an archive" })} accept=".zip,.tar.gz" onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadArchive(file); }} />
        </Stack>
        {error ? <p role="alert" className="text-supporting">{error}</p> : null}
      </Stack>
    </PopoverContent>
    </Popover>
  </Stack>;
}
