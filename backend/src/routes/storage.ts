import { clearPreviews, previewStats } from "@/lib/fileThumbnails";
// Step 9: storage, quotas, uninstall, factory reset, diagnostics (plan
// 4.15). "A Storage page (E)" reads most of what's here; none of it has
// a UI yet.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRoleOrGrant, requireRole, requireAuth } from "@/middleware/auth";
import { storageSummary, storageImpact } from "@/lib/storage";
import { listLocations, mountedVolumes, type ListSeams } from "@/lib/storageLocations";
import { bootLocations } from "@/lib/paths";
import { storageUsageOverview } from "@/lib/storage/usage";
import { listNasMounts, createNasMount, deleteNasMount } from "@/lib/nasMounts";
import { stageFactoryReset, pendingFactoryReset, cancelPendingFactoryReset, FACTORY_RESET_CONFIRMATION_PHRASE } from "@/lib/factoryReset";
import { generateDiagnostics } from "@/lib/diagnostics";
import { clearPackageCache, getCacheSourceStats, getCacheStats, OTHER_CACHE_SOURCE } from "@/lib/packageCache";
import { getStackClient, isStackConfigured } from "@/lib/stackEngine";
import { loadManifestOnly } from "@/lib/plugins";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { deleteOldCopyFromSettings, moveStatus, preflightFromSettings, startMove } from "@/lib/moveControl";
// Renamed from the bare `File` export, same reason attachments.ts's own
// toRecord() does: `File` is a Bun/Fetch global, so importing the spec's
// zod object under that name would shadow it.
import { FileObject as FileRecordSchema } from "@/lib/fileRecordObject";

export const storageRoutes = apiRouter();
let locationSeams: ListSeams = {};
export function setStorageLocationSeamsForTest(seams: ListSeams): void { locationSeams = seams; }

const CleanupItemSchema = z.object({ id: z.string(), kind: z.enum(["superseded", "orphan_folder", "partial_download", "package_cache", "previews", "rollback_copies"]), label: z.string(), bytes: z.number().nonnegative(), reversible: z.boolean(), how: z.string(), blocked: z.string().nullable() });
const underTest = () => process.env.NODE_ENV === "test" && !!process.env.MAIPAI_ROLLBACK_HELPER;
const rollbackHelper = () => (underTest() ? process.env.MAIPAI_ROLLBACK_HELPER! : "/usr/local/libexec/maipai-prune-rollbacks");
/** Runs the root helper without blocking the event loop (the list walks about 13 GB). sudo drops the environment, so the helper uses its own fixed install root. */
async function runRollbackHelper(args: string[], timeoutMs: number): Promise<{ status: number; stdout: string }> {
  const helper = rollbackHelper();
  const command = underTest() ? [helper, ...args] : ["sudo", "-n", helper, ...args];
  const env = underTest() ? { ...process.env, MAIPAI_PRUNE_TEST_ROOT: process.env.MAIPAI_INSTALL_ROOT ?? "" } : process.env;
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "ignore", env });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  try {
    const stdout = await new Response(child.stdout).text();
    return { status: await child.exited, stdout };
  } finally { clearTimeout(timer); }
}
async function rollbackCopies(): Promise<Array<{ name: string; bytes: number }>> {
  if (!existsSync(rollbackHelper())) return [];
  const result = await runRollbackHelper(["list"], 8_000);
  if (result.status !== 0) return [];
  return result.stdout.split(/\r?\n/).filter(Boolean).flatMap((line) => {
    const [name, bytesText, extra] = line.split("\t");
    const bytes = Number(bytesText);
    return name && /^data\.rolled-back-[0-9-]+$/.test(name) && extra === undefined && Number.isSafeInteger(bytes) && bytes >= 0 ? [{ name, bytes }] : [];
  });
}
async function cleanupItems() {
  const rows: Array<z.infer<typeof CleanupItemSchema>> = [];
  if (isStackConfigured()) try {
    const plan = await getStackClient().tidyPlan?.();
    for (const item of plan?.items ?? []) rows.push({ id: `tidy:${item.id}`, kind: item.kind, label: item.kind === "superseded" ? `Superseded model: ${item.id}` : item.kind === "orphan_folder" ? `Orphan model folder: ${item.id.split("/").pop()}` : `Partial download: ${item.id.split("/").pop()}`, bytes: item.bytes, reversible: true, how: item.reason, blocked: item.blocked ?? (item.reason.includes("removable after") ? item.reason : null) });
  } catch { /* Stack cleanup is unavailable until it answers. */ }
  const cacheBytes = getCacheStats().reduce((sum, item) => sum + item.sizeBytes, 0);
  if (cacheBytes) rows.push({ id: "package_cache", kind: "package_cache", label: "Package cache", bytes: cacheBytes, reversible: true, how: "Saved copies fetched by packages; they can be fetched again.", blocked: null });
  const previews = previewStats();
  if (previews.bytes) rows.push({ id: "previews", kind: "previews", label: "Previews", bytes: previews.bytes, reversible: true, how: "Previews rebuild when viewed again.", blocked: null });
  const rollbacks = await rollbackCopies();
  if (rollbacks.length > 2) rows.push({ id: "rollback-copies", kind: "rollback_copies", label: "Old update backups", bytes: rollbacks.slice(0, -2).reduce((sum, item) => sum + item.bytes, 0), reversible: true, how: `${rollbacks.length - 2} old update backups can be removed.`, blocked: null });
  return rows;
}
const cleanupListRoute = createRoute({ method: "get", path: "/cleanup", tags: ["Storage"], summary: "List safely clearable product files", middleware: [requireRole("owner", "admin")] as const, responses: { 200: { content: { "application/json": { schema: z.array(CleanupItemSchema) } }, description: "Product-owned cleanup candidates; blocked candidates remain listed." }, ...errorResponses({ 403: "Not owner/admin" }) } });
storageRoutes.openapi(cleanupListRoute, async (c) => c.json(await cleanupItems(), 200));
const cleanupRunRoute = createRoute({
  method: "post", path: "/cleanup", tags: ["Storage"], summary: "Clear selected safe product files", middleware: [requireRole("owner", "admin")] as const,
  request: { body: { content: { "application/json": { schema: z.object({ ids: z.array(z.string()).min(1).max(100) }) } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ bytes_freed: z.number().nonnegative() }) } }, description: "Bytes freed." }, ...errorResponses({ 400: "Unknown or blocked item", 500: "Cleanup helper failed" }) },
});
storageRoutes.openapi(cleanupRunRoute, async (c) => {
  const { ids } = c.req.valid("json");
  const available = await cleanupItems();
  if (new Set(ids).size !== ids.length || ids.some((id) => !available.some((item) => item.id === id))) return c.json({ error: "Unknown or blocked cleanup item." }, 400);
  const chosen = ids.map((id) => available.find((item) => item.id === id)!);
  if (chosen.some((item) => item.blocked)) return c.json({ error: "Unknown or blocked cleanup item." }, 400);
  let freed = 0;
  const tidyIds = chosen.filter((item) => item.id.startsWith("tidy:")).map((item) => item.id.slice(5));
  if (tidyIds.length) {
    const full = available.filter((item) => item.id.startsWith("tidy:") && !item.blocked).map((item) => item.id.slice(5));
    if (full.some((id) => !tidyIds.includes(id))) return c.json({ error: "Select every available model cleanup item together." }, 400);
    const result = await getStackClient().tidyRun?.(false);
    freed += result?.removed.reduce((sum, item) => sum + item.bytes, 0) ?? 0;
  }
  if (chosen.some((item) => item.id === "package_cache")) freed += clearPackageCache().bytes;
  if (chosen.some((item) => item.id === "previews")) freed += clearPreviews().bytes;
  if (chosen.some((item) => item.id === "rollback-copies")) {
    const copies = await rollbackCopies();
    const clearable = copies.slice(0, -2);
    if (clearable.length) {
      const result = await runRollbackHelper(["prune", ...clearable.map((item) => item.name)], 30_000);
      if (result.status !== 0) return c.json({ error: "Could not clear old update backups." }, 500);
      freed += clearable.reduce((sum, item) => sum + item.bytes, 0);
    }
  }
  return c.json({ bytes_freed: freed }, 200);
});

const PackageCacheSourceSchema = z.object({ source: z.string(), packageId: z.string(), label: z.string(), entryCount: z.number(), sizeBytes: z.number() });
const packageCacheRoute = createRoute({
  method: "get",
  path: "/package-cache",
  tags: ["Storage"],
  summary: "Saved copies fetched by packages, grouped by source",
  middleware: [requireRole("owner", "admin")] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(PackageCacheSourceSchema) } }, description: "Cached entries grouped by their declared source." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(packageCacheRoute, (c) => {
  const rows = new Map<string, { source: string; packageId: string; label: string; entryCount: number; sizeBytes: number }>();
  for (const row of getCacheSourceStats()) {
    if (row.source === OTHER_CACHE_SOURCE) {
      const other = rows.get(OTHER_CACHE_SOURCE) ?? { source: OTHER_CACHE_SOURCE, packageId: "other", label: "Other", entryCount: 0, sizeBytes: 0 };
      other.entryCount += row.entryCount;
      other.sizeBytes += row.sizeBytes;
      rows.set(OTHER_CACHE_SOURCE, other);
      continue;
    }
    const loaded = loadManifestOnly(row.packageId);
    const manifest = loaded.ok ? loaded.value : null;
    const sourceId = row.source.startsWith(`${row.packageId}:`) ? row.source.slice(row.packageId.length + 1) : row.source;
    const declared = manifest?.data_sources?.find((item) => item.id === sourceId);
    const sourceLabel = declared?.who || declared?.id || row.source;
    rows.set(row.source, { ...row, label: `${manifest?.display || row.packageId} · ${sourceLabel}` });
  }
  return c.json([...rows.values()], 200);
});

const clearPackageCacheRoute = createRoute({
  method: "post",
  path: "/package-cache/clear",
  tags: ["Storage"],
  summary: "Clear saved copies fetched by packages",
  middleware: [requireRole("owner", "admin")] as const,
  request: { body: { content: { "application/json": { schema: z.object({ source: z.string().optional() }) } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ removed: z.number(), bytes: z.number() }) } }, description: "Number and size of removed cache entries." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(clearPackageCacheRoute, (c) => {
  const { source } = c.req.valid("json");
  const result = clearPackageCache({ source: source === OTHER_CACHE_SOURCE ? null : source });
  const person = c.get("person");
  console.log(`[storage] package cache cleared person=${person.id} source=${source ?? "all"} removed=${result.removed} bytes=${result.bytes}`);
  return c.json(result, 200);
});

const AreaUsageSchema = z.object({ area: z.string(), bytes: z.number() });
const StorageSummarySchema = z.object({
  areas: z.array(AreaUsageSchema),
  packages: z.array(z.object({ packageId: z.string(), sizeBytes: z.number() })),
  disk: z.object({ totalBytes: z.number(), freeBytes: z.number() }),
});

const summaryRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Storage"],
  summary: "Disk usage per area and per package, plus free disk space",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  responses: {
    200: { content: { "application/json": { schema: StorageSummarySchema } }, description: "Bytes, not blocks - see storageSummary()'s own comment for how that differs from `du`." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(summaryRoute, (c) => c.json(storageSummary(), 200));

const StorageLocationClassSchema = z.object({
  id: z.string(),
  title: z.string(),
  level: z.enum(["basic", "advanced", "expert"]),
  folder: z.string(),
  source: z.enum(["env", "record", "default"]),
  available: z.boolean(),
  sizeBytes: z.number(),
  drive: z.string().nullable(),
});
const StorageLocationDiskSchema = z.object({
  mountPoint: z.string(),
  label: z.string(),
  filesystem: z.string(),
  kind: z.string(),
  freeBytes: z.number().nullable(),
  warnings: z.array(z.string()),
});
const StorageLocationsSchema = z.object({ classes: z.array(StorageLocationClassSchema), disks: z.array(StorageLocationDiskSchema) });

const locationsRoute = createRoute({
  method: "get",
  path: "/locations",
  tags: ["Storage"],
  summary: "Where each data class lives, how big it is, and which disks hold them",
  middleware: [requireRole("owner", "admin")] as const,
  responses: {
    200: { content: { "application/json": { schema: StorageLocationsSchema } }, description: "One row per data class in DATA_CLASSES' order, then one row per distinct volume those folders sit on." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(locationsRoute, async (c) => c.json(await listLocations(bootLocations, undefined, { volumes: mountedVolumes, ...locationSeams }), 200));

// DATA-LOCATION-02c: the move from Settings > Storage. Owner or admin only.
// Preflight changes nothing; a move takes a backup, records the plan, and
// stops the hub (exit 75) so the boot guard's move-mode child can copy.
// DATA-LOCATION-02d: a move of online classes only runs with the hub up
// (`online` in the answer); `refetch` asks a refetch class to download again.
const MoveRequestsSchema = z.object({
  moves: z.array(z.object({ classId: z.string().min(1), to: z.string().min(1), refetch: z.boolean().optional() })).min(1).max(DATA_CLASSES.length),
});
const MoveSizeSchema = z.object({ classId: z.string(), title: z.string(), from: z.string(), to: z.string(), bytes: z.number(), sameVolume: z.boolean(), kind: z.enum(["rename", "copy", "empty", "refetch"]), refetchable: z.boolean() });
const MovePreflightSchema = z.object({ ok: z.boolean(), problems: z.array(z.string()), notes: z.array(z.string()), sizes: z.array(MoveSizeSchema), supervised: z.boolean(), busy: z.array(z.string()), online: z.boolean() });
const absoluteTargets = (moves: Array<{ to: string }>) => moves.every((m) => isAbsolute(m.to));
const RELATIVE_TARGET = "Each target must be a full folder path, for example /Volumes/Mirror/MaiPai.";

const movePreflightRoute = createRoute({
  method: "post", path: "/move/preflight", tags: ["Storage"], summary: "Check a move of data classes without changing anything",
  middleware: [requireRole("owner", "admin")] as const,
  request: { body: { content: { "application/json": { schema: MoveRequestsSchema } } } },
  responses: { 200: { content: { "application/json": { schema: MovePreflightSchema } }, description: "The plan, its space per class, and every reason it is refused (empty when it may start)." }, ...errorResponses({ 400: "A target is not a full path", 403: "Not owner/admin" }) },
});
storageRoutes.openapi(movePreflightRoute, (c) => {
  const { moves } = c.req.valid("json");
  if (!absoluteTargets(moves)) return c.json({ error: RELATIVE_TARGET }, 400);
  return c.json(preflightFromSettings(moves), 200);
});

const moveStartRoute = createRoute({
  method: "post", path: "/move", tags: ["Storage"], summary: "Move the chosen data classes: with MaiPai up when all of them can, else back up, stop and move",
  middleware: [requireRole("owner", "admin")] as const,
  request: { body: { content: { "application/json": { schema: MoveRequestsSchema } } } },
  responses: {
    202: { content: { "application/json": { schema: z.object({ moveId: z.string(), backup: z.object({ filename: z.string(), createdAt: z.string() }).nullable(), online: z.boolean(), preflight: MovePreflightSchema }) } }, description: "Offline: the backup succeeded and the move is planned; MaiPai stops in a moment and starts again when the move is done. Online: the move is running with MaiPai up; follow it on GET /move." },
    409: { content: { "application/json": { schema: z.object({ error: z.string(), problems: z.array(z.string()) }) } }, description: "Refused; nothing changed." },
    ...errorResponses({ 400: "A target is not a full path", 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(moveStartRoute, async (c) => {
  const { moves } = c.req.valid("json");
  if (!absoluteTargets(moves)) return c.json({ error: RELATIVE_TARGET }, 400);
  const result = await startMove(moves);
  if (!result.ok) return c.json({ error: result.problems[0] ?? "The move did not start.", problems: result.problems }, 409);
  return c.json({ moveId: result.moveId, backup: result.backup, online: result.online, preflight: result.preflight }, 202);
});

const MoveStepSchema = z.object({ class: z.string(), from: z.string(), to: z.string(), mode: z.string(), staging: z.string().nullable(), state: z.string() }).passthrough();
const moveStatusRoute = createRoute({
  method: "get", path: "/move", tags: ["Storage"], summary: "The move in progress or the last one, and the old copies kept",
  middleware: [requireRole("owner", "admin")] as const,
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            supervised: z.boolean(),
            move: z.object({ id: z.string(), bootAttempts: z.number(), steps: z.array(MoveStepSchema) }).nullable(),
            plan: z.object({ moveId: z.string(), state: z.string(), requests: z.array(z.object({ classId: z.string(), to: z.string(), refetch: z.boolean().optional() })), requestedAt: z.string(), updatedAt: z.string(), backup: z.object({ filename: z.string(), createdAt: z.string() }).nullable(), message: z.string().optional() }).passthrough().nullable(),
            oldCopies: z.array(z.object({ classId: z.string(), moveId: z.string(), path: z.string(), retiredAt: z.string().nullable(), deletable: z.boolean(), reason: z.string().nullable() })),
          }),
        },
      },
      description: "The record's move field, the move's note, and each old copy that may be deleted.",
    },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(moveStatusRoute, (c) => c.json(moveStatus(), 200));

const deleteOldCopyRoute = createRoute({
  method: "post", path: "/move/delete-old-copy", tags: ["Storage"], summary: "Delete the old copy a proven move left behind, for one class",
  middleware: [requireRole("owner", "admin")] as const,
  request: { body: { content: { "application/json": { schema: z.object({ moveId: z.string().min(1), classId: z.string().min(1) }) } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ deleted: z.array(z.string()), removedFolder: z.boolean() }) } }, description: "What was deleted." },
    409: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "Refused; nothing was deleted." },
    ...errorResponses({ 400: "Unknown class", 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(deleteOldCopyRoute, (c) => {
  const result = deleteOldCopyFromSettings(c.req.valid("json"));
  if (!result.ok) return c.json({ error: result.reason }, result.status);
  return c.json({ deleted: result.deleted, removedFolder: result.removedFolder }, 200);
});

const StorageImpactSchema = z.object({
  disk: z.object({ totalBytes: z.number(), freeBytes: z.number() }),
  requiredBytes: z.number(),
  freeBytesAfter: z.number(),
  fits: z.boolean(),
});

const impactRoute = createRoute({
  method: "get",
  path: "/impact",
  tags: ["Storage"],
  summary: "Free space at a chosen path, before and after installing something of a given size",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  request: {
    query: z.object({
      path: z.string().openapi({ param: { name: "path", in: "query" }, example: "/Volumes/library-drive" }),
      requiredBytes: z.coerce.number().nonnegative().openapi({ param: { name: "requiredBytes", in: "query" }, example: 14_400_000_000 }),
    }),
  },
  responses: {
    200: { content: { "application/json": { schema: StorageImpactSchema } }, description: "path falls back to the hub's own data folder when it doesn't exist yet (an external drive not currently mounted, say) - diskUsage()'s own fallback." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(impactRoute, (c) => {
  const { path, requiredBytes } = c.req.valid("query");
  return c.json(storageImpact(path, requiredBytes), 200);
});

const NasMountSchema = z.object({
  id: z.string(),
  label: z.string(),
  path: z.string(),
  scanPaths: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const listMountsRoute = createRoute({
  method: "get",
  path: "/nas-mounts",
  tags: ["Storage"],
  summary: "Declared NAS mounts (no scanner reads these yet)",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(NasMountSchema) } }, description: "Every declared mount." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(listMountsRoute, (c) => c.json(listNasMounts(), 200));

const createMountRoute = createRoute({
  method: "post",
  path: "/nas-mounts",
  tags: ["Storage"],
  summary: "Declare a NAS mount - a share already mounted at the OS level",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  request: {
    body: { content: { "application/json": { schema: z.object({ label: z.string(), path: z.string(), scanPaths: z.array(z.string()).default([]) }) } } },
  },
  responses: {
    201: { content: { "application/json": { schema: NasMountSchema } }, description: "Declared." },
    ...errorResponses({ 400: "Invalid label/path", 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(createMountRoute, (c) => {
  const { label, path, scanPaths } = c.req.valid("json");
  const result = createNasMount(label, path, scanPaths);
  if (!result.ok || !result.value) return c.json({ error: result.error ?? "invalid mount" }, 400);
  return c.json(result.value, 201);
});

const deleteMountRoute = createRoute({
  method: "delete",
  path: "/nas-mounts/{id}",
  tags: ["Storage"],
  summary: "Remove a declared NAS mount",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Removed." },
    ...errorResponses({ 403: "Not owner/admin", 404: "No such mount" }),
  },
});
storageRoutes.openapi(deleteMountRoute, (c) => {
  if (!deleteNasMount(c.req.valid("param").id)) return c.json({ error: "no such mount" }, 404);
  return c.json({ success: true as const }, 200);
});

// Factory reset: owner-only, no grant widening - the same posture the
// emergency kit route takes, and for the same reason: this is a
// different order of consequence than "who may run a backup."
const PendingFactoryResetSchema = z.object({ stagedAt: z.string(), backupFilename: z.string() });

const pendingResetRoute = createRoute({
  method: "get",
  path: "/factory-reset/pending",
  tags: ["Storage"],
  summary: "The factory reset staged for the next boot, if any",
  middleware: [requireRole("owner")] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ pending: PendingFactoryResetSchema.nullable() }) } }, description: "Null if nothing is staged." },
    ...errorResponses({ 403: "Owner only" }),
  },
});
storageRoutes.openapi(pendingResetRoute, (c) => c.json({ pending: pendingFactoryReset() }, 200));

const stageResetRoute = createRoute({
  method: "post",
  path: "/factory-reset",
  tags: ["Storage"],
  summary: `Stage a factory reset at the next boot - takes a fresh backup first, requires typing "${FACTORY_RESET_CONFIRMATION_PHRASE}"`,
  middleware: [requireRole("owner")] as const,
  request: { body: { content: { "application/json": { schema: z.object({ confirmation: z.string() }) } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ backupFilename: z.string() }) } }, description: "Staged. Restart the hub to apply it." },
    ...errorResponses({ 400: "Wrong confirmation phrase, or the safety backup failed", 403: "Owner only" }),
  },
});
storageRoutes.openapi(stageResetRoute, async (c) => {
  const { confirmation } = c.req.valid("json");
  const result = await stageFactoryReset(confirmation);
  if (!result.ok) return c.json({ error: result.error ?? "could not stage a factory reset" }, 400);
  return c.json({ backupFilename: result.backupFilename! }, 200);
});

const cancelResetRoute = createRoute({
  method: "post",
  path: "/factory-reset/cancel",
  tags: ["Storage"],
  summary: "Cancel a staged factory reset",
  middleware: [requireRole("owner")] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ cancelled: z.boolean() }) } }, description: "Whether there was anything to cancel." },
    ...errorResponses({ 403: "Owner only" }),
  },
});
storageRoutes.openapi(cancelResetRoute, (c) => c.json({ cancelled: cancelPendingFactoryReset() }, 200));

// STORE-PAGE-01: the Storage settings page's one read - every signed-in
// person may call this (unlike every other route in this file, all
// owner/admin only), because the row-visibility rule lives inside
// storageUsageOverview() itself (a child sees only their own row, never
// the household total or a sibling's row), the same "self, or an owner/
// admin" shape settings' own person-scope reads already enforce - not a
// second gate re-applied here.
// `kind` reuses the spec's own closed enum (image/video/audio/document/
// story/other) rather than a bare `z.string()` - a code review caught the
// widened type, which would have let the generated OpenAPI docs drift
// from `file.schema.json`'s real shape (STORE-SPEC-01's "one definition").
const KindBreakdownSchema = z.object({ kind: FileRecordSchema.shape.kind, bytes: z.number() });
const PersonStorageRowSchema = z.object({
  personId: z.string(),
  displayName: z.string(),
  role: z.string(),
  usageBytes: z.number(),
  capBytes: z.number(),
  byKind: z.array(KindBreakdownSchema),
});
const StorageUsageOverviewSchema = z.object({
  people: z.array(PersonStorageRowSchema),
  household: z.object({ usageBytes: z.number(), capBytes: z.number(), inherited: z.object({ files: z.number(), bytes: z.number() }) }).nullable(),
});

const usageRoute = createRoute({
  method: "get",
  path: "/usage",
  tags: ["Storage"],
  summary: "Per-person storage usage against cap, largest kinds, and the household total",
  description: "An owner/admin sees every active person's row plus the household total; anyone else sees a single row (themself only) and a null household - the same numbers lib/storage/usage.ts's personUsageBytes()/householdUsageBytes()/personCapBytes()/householdCapBytes() compute for the record API's own cap enforcement (STORE-CAP-01) and for the performance dashboard's disk panel (GET /api/performance).",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: StorageUsageOverviewSchema } }, description: "Real numbers, computed straight from the File records." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
storageRoutes.openapi(usageRoute, (c) => c.json(storageUsageOverview(c.get("person")), 200));

// Diagnostics: owner/admin, no grant widening either - a support bundle
// still names every person's role/enabled state and the household's own
// non-secret settings, closer to "admin business" than a routine
// backups.run action a grant should be able to open up.
const DiagnosticsSchema = z.object({
  generatedAt: z.string(),
  schemaVersion: z.number(),
  hub: z.object({ instanceId: z.string() }),
  people: z.array(z.object({ id: z.string(), role: z.string(), enabled: z.boolean(), source: z.string(), createdAt: z.string() })),
  endpointCount: z.number(),
  issues: z.array(z.object({ source: z.string(), key: z.string(), severity: z.string(), createdAt: z.string(), resolvedAt: z.string().nullable() })),
  packages: z.array(z.object({ packageId: z.string(), status: z.string(), smokeOk: z.boolean().nullable() })),
  settings: z.array(z.object({ key: z.string(), value: z.any() })),
  storage: StorageSummarySchema,
});

const diagnosticsRoute = createRoute({
  method: "get",
  path: "/diagnostics",
  tags: ["Storage"],
  summary: "A redacted diagnostics report - no secret, address, or family name (spec/diagnostics/to-redact.json)",
  middleware: [requireRole("owner", "admin")] as const,
  responses: {
    200: { content: { "application/json": { schema: DiagnosticsSchema } }, description: "Safe to share with support." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
storageRoutes.openapi(diagnosticsRoute, (c) => c.json(generateDiagnostics(), 200));

const previewsSchema = z.object({ removed: z.number(), bytes: z.number() });
for (const method of ["get", "delete"] as const) {
  const route = createRoute({
    method, path: "/previews", tags: ["Storage"], summary: method === "get" ? "Previews disk usage" : "Clear previews",
    middleware: [requireRole("owner", "admin")] as const,
    responses: { 200: { content: { "application/json": { schema: previewsSchema } }, description: "Preview count and bytes." }, ...errorResponses({ 403: "Not owner/admin" }) },
  });
  storageRoutes.openapi(route, (c) => c.json(method === "get" ? previewStats() : clearPreviews(),200));
}
