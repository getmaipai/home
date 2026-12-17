import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { PlainSection } from "@/apps/settings/PlainSection";
import { tableColumns, useDataTableModel } from "@/shell/components/dataTableModel";
import { DataTableControls } from "@/shell/components/DataTableControls";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { DataTable, type DataTableColumn } from "@maipai/ui/src/elements/data-table";
import { formatBytes } from "@maipai/ui/src/format";
import { api, type StorageLocations } from "@/lib/api";
import { StorageMove } from "./StorageMove";

type Disk = StorageLocations["disks"][number];
type Folder = StorageLocations["classes"][number];

/** The row shape each table draws. `useDataTableModel` sorts and filters on the row's own keys, so a column
 * whose value is derived (a disk's free space, a folder's drive name) gets its own key here instead of being
 * recomputed inside every cell. */
type DiskRow = { drive: string; kind: string; free: string; warnings: string };
type FolderRow = { what: string; folder: string; drive: string; size: string };

function diskRow(disk: Disk): DiskRow {
  return {
    drive: disk.label || disk.mountPoint,
    kind: disk.kind,
    free: disk.freeBytes === null ? i18n._({ id: "Unknown", message: "Unknown" }) : formatBytes(disk.freeBytes),
    warnings: disk.warnings.join(", "),
  };
}

function folderRow(folder: Folder, disks: Disk[]): FolderRow {
  return {
    what: folder.title,
    folder: folder.folder,
    // A folder that is not available, or whose drive is not on any mounted disk, reads as not connected;
    // otherwise the disk's own name.
    drive: !folder.available && folder.source !== "record" ? i18n._({ id: "Not used yet", message: "Not used yet" }) : !folder.available || folder.drive === null ? i18n._({ id: "Not connected", message: "Not connected" }) : disks.find((disk) => disk.mountPoint === folder.drive)?.label || folder.drive,
    size: formatBytes(folder.sizeBytes),
  };
}

/** DATA-LOCATION-02a part 2: where the household's data actually sits. The hub answers with two lists - one row per class of stored data (the folder it lives in, which drive that folder is on, how big it is) and one row per mounted disk (its label, kind, free space and any warning about it). Both are drawn as tables exactly like this page's own "Saved data by source" table, so a person reads one shape twice instead of learning a second one. Only the `basic` classes are shown to start: an owner who wants the advanced and expert folders presses "Show all folders". */
export function StorageLocationsSection() {
  const [allFolders, setAllFolders] = useState(false);
  const locations = useQuery({ queryKey: ["storage-locations"], queryFn: () => api.storageLocations() });

  const diskColumns: DataTableColumn<DiskRow>[] = tableColumns<DiskRow>(
    ["drive", "kind", "free"],
    undefined,
    {
      drive: i18n._({ id: "Drive", message: "Drive" }),
      kind: i18n._({ id: "Type", message: "Type" }),
      free: i18n._({ id: "Free", message: "Free" }),
    },
  );
  const diskCells = (id: string) => (row: DiskRow) => {
    if (id === "drive") return (
      <div>
        <div>{row.drive}</div>
        {/* Warnings sit under the drive name in muted text: context for that drive, not a headline. */}
        {row.warnings ? <div className="text-supporting text-muted-foreground">{row.warnings}</div> : null}
      </div>
    );
    return row[id as keyof DiskRow];
  };
  const diskColumnsWithCells: DataTableColumn<DiskRow>[] = diskColumns.map((column) => ({ ...column, cell: diskCells(column.id) }));

  const folderColumns: DataTableColumn<FolderRow>[] = tableColumns<FolderRow>(
    ["what", "drive", "size"],
    undefined,
    {
      what: i18n._({ id: "What", message: "What" }),
      drive: i18n._({ id: "Drive", message: "Drive" }),
      size: i18n._({ id: "Size", message: "Size" }),
    },
  );
  const folderCells = (id: string) => (row: FolderRow) => {
    if (id === "what") return (
      <div>
        <div>{row.what}</div>
        <div className="text-supporting text-muted-foreground break-all">{row.folder}</div>
      </div>
    );
    return row[id as keyof FolderRow];
  };
  const folderColumnsWithCells: DataTableColumn<FolderRow>[] = folderColumns.map((column) => ({ ...column, cell: folderCells(column.id) }));

  // Both models are built here, above the render callback: `useDataTableModel` owns the filter, sort and page
  // state, so calling it inside the callback would rebuild that state on every render.
  const disksModel = useDataTableModel((locations.data?.disks ?? []).map(diskRow), diskColumnsWithCells, i18n._({ id: "No drives are mounted yet.", message: "No drives are mounted yet." }));
  const disks = locations.data?.disks ?? [];
  const folders = (locations.data?.classes ?? []).filter((row) => allFolders || row.level === "basic");
  const foldersModel = useDataTableModel(folders.map((row) => folderRow(row, disks)), folderColumnsWithCells, i18n._({ id: "Nothing is stored yet.", message: "Nothing is stored yet." }));

  return (
    <PlainSection heading={i18n._({ id: "Where your data is kept", message: "Where your data is kept" })}>
      <AsyncState
        data={locations.data}
        error={locations.isError}
        isFetching={locations.isFetching}
        onRetry={() => void locations.refetch()}
        errorMessage={i18n._({ id: "The list of places your data is kept did not load. Reload the page and try again.", message: "The list of places your data is kept did not load. Reload the page and try again." })}
      >
        {(loaded) => (
          <>
            <DataTable {...disksModel.tableProps} caption={i18n._({ id: "Drives", message: "Drives" })} getRowId={(row) => row.drive} />
            {disks.length >= 10 ? <DataTableControls model={disksModel} /> : null}
            <DataTable {...foldersModel.tableProps} caption={i18n._({ id: "Folders", message: "Folders" })} getRowId={(row) => row.what} />
            {folders.length >= 10 ? <DataTableControls model={foldersModel} /> : null}
            {!allFolders && (loaded?.classes ?? []).some((row) => row.level !== "basic") && (
              <Button type="button" variant="ghost" onClick={() => setAllFolders(true)}>
                {i18n._({ id: "Show all folders", message: "Show all folders" })}
              </Button>
            )}
            <StorageMove folders={loaded?.classes ?? []} />
          </>
        )}
      </AsyncState>
    </PlainSection>
  );
}