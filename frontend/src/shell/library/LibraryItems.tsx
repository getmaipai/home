import { i18n } from "@lingui/core";
// The items of one section, drawn as the kit's tile grid or as the kit's table. Both open the same per-item menu.
import { createElement, useMemo, useRef, useState, useEffect, type ReactElement } from "react";
import { FileGrid } from "@maipai/ui/src/primitives/FileGrid";
import type { FileTileData } from "@maipai/ui/src/primitives/FileTile";
import { DataTable, type DataTableColumn, type DataTableSort } from "@maipai/ui/src/elements/data-table";
import type { ContextMenuItem } from "@maipai/ui/src/elements/context-menu";
import { ShortcutKeys } from "@maipai/ui/src/elements/shortcut-keys";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { SafeImage, type ImageFallbackKind } from "@maipai/ui/src/primitives/SafeImage";
import { getIcon } from "@maipai/ui/src/icons";
import { formatBytes } from "@maipai/ui/src/format";
import { formatRelative } from "@/lib/time";
import { api, type LibraryItem, type Roster } from "@/lib/api";
import { canShareFiles, extensionOf, fileKind, hasThumbnail, isAdultRole, ownerName, secondaryLine, spokenDetail, type SortId } from "./libraryModel";

const MoreIcon = getIcon("more-horizontal");
const OpenLockIcon = getIcon("lock-open");
const OpenIcon = getIcon("external-link");
const DownloadIcon = getIcon("download");
const ShareIcon = getIcon("share-2");
const PencilIcon = getIcon("pencil");
const PinIcon = getIcon("pin");
const LockIcon = getIcon("lock");
const TrashIcon = getIcon("trash-2");

export interface ItemActions {
  open(item: LibraryItem): void;
  rename(item: LibraryItem): void;
  keep(item: LibraryItem): void;
  share(item: LibraryItem): void;
  trash(item: LibraryItem): void;
  recheck(item: LibraryItem): void;
  adultMark(item: LibraryItem): void;
  adultUnmark(item: LibraryItem): void;
}

/** What the menu offers. The hub refuses the rest again, so this only keeps the menu short. */
export function itemMenuModel(item: LibraryItem, me: Roster, actions: ItemActions): ContextMenuItem[] {
  const mine = item.owner.id === me.id;
  const ownerReason = i18n._({ id: "Only {owner} can change this file.", message: "Only {owner} can change this file.", values: { owner: item.owner.display_name } });
  const model: ContextMenuItem[] = [
    { id: "open", label: i18n._({ id: "Open", message: "Open" }), icon: OpenIcon, shortcut: "Space", onSelect: () => actions.open(item) },
    { id: "download", label: i18n._({ id: "Download", message: "Download" }), icon: DownloadIcon, onSelect: () => { window.location.href = api.fileContentUrl(item.id); } },
  ];
  if (mine && canShareFiles(me)) model.push({ id: "share", label: i18n._({ id: "Share", message: "Share" }), icon: ShareIcon, onSelect: () => actions.share(item) });
  else if (!mine && canShareFiles(me)) model.push({ id: "share", label: i18n._({ id: "Share", message: "Share" }), icon: ShareIcon, disabledReason: ownerReason });
  if (mine) model.push({ id: "rename", label: i18n._({ id: "Rename", message: "Rename" }), icon: PencilIcon, onSelect: () => actions.rename(item) });
  else model.push({ id: "rename", label: i18n._({ id: "Rename", message: "Rename" }), icon: PencilIcon, disabledReason: ownerReason });
  if (mine && item.retention !== "kept") model.push({ id: "keep", label: i18n._({ id: "Keep", message: "Keep" }), icon: PinIcon, onSelect: () => actions.keep(item) });
  else if (!mine) model.push({ id: "keep", label: i18n._({ id: "Keep", message: "Keep" }), icon: PinIcon, disabledReason: ownerReason });
  if (mine && isAdultRole(me) && item.kind === "image" && item.audience === "adult-only") model.push({ id: "recheck", label: i18n._({ id: "Mark all-ages", message: "Mark all-ages" }), onSelect: () => actions.recheck(item) });
  if (mine && item.adult?.can_mark) model.push({ id: "lock", label: i18n._({ id: "Lock", message: "Lock" }), icon: LockIcon, onSelect: () => actions.adultMark(item) });
  if (mine && item.adult?.can_clear) model.push({ id: "unlock", label: i18n._({ id: "Remove lock", message: "Remove lock" }), icon: OpenLockIcon, onSelect: () => actions.adultUnmark(item) });
  model.push({ separator: true });
  if (mine) model.push({ id: "delete", label: i18n._({ id: "Delete", message: "Delete" }), icon: TrashIcon, shortcut: "Del", danger: true, onSelect: () => actions.trash(item) });
  else model.push({ id: "delete", label: i18n._({ id: "Delete", message: "Delete" }), icon: TrashIcon, shortcut: "Del", danger: true, disabledReason: ownerReason });
  return model;
}

function modelDropdown(items: ContextMenuItem[]) {
  return <DropdownMenuContent align="end">{items.map((item, index) => "separator" in item
    ? <DropdownMenuSeparator key={`separator-${index}`} />
    : <DropdownMenuItem key={item.id} disabled={Boolean(item.disabledReason)} title={item.disabledReason} data-danger={item.danger ? "" : undefined} onSelect={() => { if (!item.disabledReason) item.onSelect?.(); }}>
      {item.icon ? typeof item.icon === "function" || typeof item.icon === "object" && "render" in item.icon ? createElement(item.icon as React.ComponentType<{ className?: string }> , { className: "size-4" }) : item.icon as ReactElement : null}<span>{item.label}</span>{item.shortcut ? <ShortcutKeys keys={item.shortcut} /> : null}
    </DropdownMenuItem>)}</DropdownMenuContent>;
}

/** Dropdown rendering shares the same model as the tile context menu. */
export function itemMenu(item: LibraryItem, me: Roster, actions: ItemActions) {
  return modelDropdown(itemMenuModel(item, me, actions));
}

export function tileOf(item: LibraryItem, me: Roster): FileTileData {
  const extension = extensionOf(item);
  return {
    id: item.id,
    name: item.name,
    kind: fileKind(item.kind),
    thumbnailUrl: hasThumbnail(item) ? item.thumb_url : null,
    ...(extension ? { extension } : {}),
    durationSeconds: item.duration_seconds,
    secondary: item.unlocked
      ? <span className="inline-flex items-center gap-1"><OpenLockIcon aria-hidden className="size-3.5 shrink-0" /><span>{i18n._({ id: "Unlocked", message: "Unlocked" })} · {secondaryLine(item, me)}</span></span>
      : secondaryLine(item, me),
    description: spokenDetail(item, me),
    sharedWith: item.shared_with.household ? [{ id: "household", name: "everyone in the home", seed: "household" }] : [],
  };
}

interface ItemsProps {
  items: readonly LibraryItem[];
  me: Roster;
  layout: "grid" | "list";
  phone: boolean;
  selectedIds: readonly string[];
  onSelectionChange: (ids: string[]) => void;
  selectionMode: boolean;
  onExitSelectionMode: () => void;
  actions: ItemActions;
  sort: SortId;
  onSort: (sort: SortId) => void;
}
interface OpenMenu { item: LibraryItem; point: { x: number; y: number } }

const SORT_TO_TABLE: Record<SortId, DataTableSort> = {
  newest: { columnId: "modified", direction: "desc" }, oldest: { columnId: "modified", direction: "asc" },
  name: { columnId: "name", direction: "asc" }, size: { columnId: "size", direction: "desc" },
};

const THUMB_KIND: Record<string, ImageFallbackKind> = { image: "picture", video: "video", audio: "music", document: "file" };

export function NameCell({ item }: { item: LibraryItem }) {
  const kind = THUMB_KIND[fileKind(item.kind) as string] ?? "file";
  return (
    <span className="flex min-w-0 items-center gap-3">
      <span className="flex size-12 shrink-0 overflow-hidden rounded-md">
        <SafeImage src={hasThumbnail(item) ? item.thumb_url : null} kind={kind} alt="" width={48} height={48} decoding="async" className="size-full object-cover" />
      </span>
      {item.unlocked ? <OpenLockIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : null}
      <span className="min-w-0 truncate text-base font-medium text-foreground">{item.name}</span>
    </span>
  );
}

export function LibraryItems({ items, me, layout, phone, selectedIds, onSelectionChange, selectionMode, onExitSelectionMode, actions, sort, onSort }: ItemsProps) {
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const tiles = useMemo(() => items.map((item) => tileOf(item, me)), [items, me]);
  const [openMenu, setOpenMenu] = useState<OpenMenu | null>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (openMenu) menuTrigger.current?.focus(); }, [openMenu]);

  if (layout === "grid") {
    return <><FileGrid
      captionOnArt
      items={tiles}
      label={i18n._({ id: "Library files", message: "Library files" })}
      selectedIds={selectedIds}
      onSelectionChange={onSelectionChange}
      selectionMode={selectionMode}
      onExitSelectionMode={onExitSelectionMode}
      onOpen={(id) => { const item = byId.get(id); if (item) actions.open(item); }}
      onTileContextMenu={(tile, point) => { const item = byId.get(tile.id); if (item && selectedIds.length === 0) setOpenMenu({ item, point }); }}
      wrapActions={(id, button: ReactElement) => {
        const item = byId.get(id);
        return item ? <DropdownMenu><DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>{modelDropdown(itemMenuModel(item, me, actions))}</DropdownMenu> : button;
      }}
      tileMenuButton={(tile) => {
        const item = byId.get(tile.id);
        return item ? <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={`Actions for ${item.name}`}><MoreIcon aria-hidden className="size-4" /></Button></DropdownMenuTrigger>{modelDropdown(itemMenuModel(item, me, actions))}</DropdownMenu> : null;
      }}
      density={phone ? "compact" : "slider"}
    />{openMenu ? <DropdownMenu open onOpenChange={(open) => { if (!open) setOpenMenu(null); }}><DropdownMenuTrigger asChild><button ref={menuTrigger} type="button" aria-label={i18n._({ id: "File menu", message: "File menu" })} style={{ position: "fixed", left: openMenu.point.x, top: openMenu.point.y, width: 1, height: 1, opacity: 0 }} /></DropdownMenuTrigger>{modelDropdown(itemMenuModel(openMenu.item, me, actions))}</DropdownMenu> : null}</>;
  }
  const columns: DataTableColumn<LibraryItem>[] = [
    { id: "name", header: "Name", sortable: true, cell: (item) => <NameCell item={item} />, minWidth: 220 },
    { id: "type", header: "Type", minWidth: 80, cell: (item) => extensionOf(item) ?? fileKind(item.kind) },
    { id: "size", header: "Size", align: "end", sortable: true, minWidth: 88, cell: (item) => formatBytes(item.size_bytes) },
    { id: "owner", header: "Owner", minWidth: 96, cell: (item) => ownerName(item, me) },
    { id: "shared", header: "Shared with", minWidth: 120, cell: (item) => item.shared_with.household ? "Everyone in the home" : item.shared_with.count > 0 ? i18n._({ id: "{count, plural, one {# person} other {# people}}", message: "{count, plural, one {# person} other {# people}}", values: { count: item.shared_with.count } }) : "Only the owner" },
    { id: "modified", header: "Added", sortable: true, minWidth: 168, cell: (item) => (
      <span className="flex items-center justify-between gap-2">
        <span>{formatRelative(item.created_at)}</span>
        <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={`Actions for ${item.name}`}><MoreIcon aria-hidden className="size-4" /></Button></DropdownMenuTrigger>{modelDropdown(itemMenuModel(item, me, actions))}</DropdownMenu>
      </span>
    ) },
  ];
  return <><DataTable rows={items} columns={columns} caption={i18n._({ id: "Library files", message: "Library files" })} getRowId={(item) => item.id} getRowLabel={(item) => item.name} selectedIds={selectedIds} onSelectionChange={onSelectionChange} selectionMode={selectionMode} sort={SORT_TO_TABLE[sort]} onSortChange={(next) => {
    if (!next) return onSort("newest");
    onSort(next.columnId === "name" ? "name" : next.columnId === "size" ? "size" : next.direction === "asc" ? "oldest" : "newest");
  }} /></>;
}
