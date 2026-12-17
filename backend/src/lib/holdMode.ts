// DATA-LOCATION-01b: hold mode. The folder for the household's records or keys
// is missing or is not the recorded one. This runs as a child of the boot
// guard, which keeps the machine lock and waits synchronously, so nothing
// else of the hub is ever evaluated. It never imports @/app or @/db and it
// never creates anything under a recorded path.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkFolderMarker, classGeneration, resolveClassLocation, writeDataLocation } from "@maipai/core/src/dataLocation";
import { findVolume } from "@maipai/core/src/volumeIdentity";
import { DATA_CLASSES, dataClassById } from "./dataClasses";
import { resolveLocations, type BootLocations } from "./dataRecord";

/** The exit that asks the service manager to start the hub again. */
export const HOLD_RESTART_CODE = 75;
export const HOLD_FILE = "data-hold.json";

export interface MissingClass {
  id: string;
  title: string;
  path: string;
  label: string | null;
  holds: boolean;
}

/** Every recorded class whose folder is not the recorded one right now. */
export function missingClasses(locations: BootLocations): MissingClass[] {
  const record = locations.record;
  if (!record) return [];
  const missing: MissingClass[] = [];
  for (const cls of DATA_CLASSES) {
    const { path, source } = resolveClassLocation(dataClassById(cls.id), locations);
    if (source !== "record") continue;
    const check = checkFolderMarker(path, {
      class: cls.id,
      householdFolderId: record.householdFolderId,
      generation: classGeneration(record, cls.id),
    });
    if (check.ok) continue;
    const volume = record.classes[cls.id]?.volume ?? record.root.volume;
    missing.push({ id: cls.id, title: cls.title, path, label: volume?.label ?? null, holds: cls.whenMissing === "hold" });
  }
  return missing;
}

/** A drive that came back under another name: where the recorded volume is
 * mounted now holds a folder with the right marker, so the record follows it.
 * The marker, not the path, is the proof. Returns true when it rewrote. */
export async function relinkByVolume(locations: BootLocations, find: typeof findVolume = findVolume): Promise<boolean> {
  const record = locations.record;
  if (!record) return false;
  let changed = false;
  for (const { id } of missingClasses(locations)) {
    const entry = record.classes[id];
    if (!entry?.path || !entry.volume) continue;
    let mounted: Awaited<ReturnType<typeof findVolume>>;
    try {
      mounted = await find(entry.volume.id);
    } catch {
      continue;
    }
    if (!mounted) continue;
    const path = join(mounted.mountPoint, ...entry.volume.relativePath.split("/").filter(Boolean));
    const check = checkFolderMarker(path, { class: id, householdFolderId: record.householdFolderId, generation: classGeneration(record, id) });
    if (!check.ok) continue;
    entry.path = path;
    changed = true;
  }
  if (changed) writeDataLocation(locations.recordPath, record, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
  return changed;
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Only the machine itself sees full paths: this page has no sign-in. A
 * forwarded request came through a proxy, so it is not the machine itself. */
export function isFromThisMachine(address: string | undefined, headers: Headers): boolean {
  if (headers.has("x-forwarded-for") || headers.has("forwarded")) return false;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

export function holdResponse(url: URL, missing: MissingClass[], local: boolean): Response {
  const items = missing.filter((m) => m.holds).map((m) => ({
    id: "storage.class_missing",
    key: m.id,
    severity: "critical",
    title: "MaiPai can't find its storage drive",
    detail: `${m.title}: ${m.label ? `on the drive "${m.label}", ` : ""}folder ${local ? m.path : m.path.split(/[\\/]/).pop()}. Plug the drive in or put the folder back.`,
  }));
  if (url.pathname.startsWith("/api/")) {
    const body = { state: "waiting_for_storage", items };
    return Response.json(body, { status: url.pathname === "/api/health" ? 200 : 503 });
  }
  const list = items.map((i) => `<li>${escapeHtml(i.detail)}</li>`).join("");
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="30"><title>MaiPai is waiting</title>` +
      `<body style="font-family:system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem"><h1>MaiPai can't find its storage drive</h1>` +
      `<p>Nothing was created or changed. MaiPai starts by itself once the drive is back.</p><ul>${list}</ul>`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

async function serve(): Promise<never> {
  const locations = resolveLocations({ env: process.env, repoRoot: process.env.MAIPAI_HOLD_REPO_ROOT! });
  const holdPath = join(dirname(locations.recordPath), HOLD_FILE);
  const parent = process.ppid;
  const interval = Number(process.env.MAIPAI_HOLD_INTERVAL_MS) || 30_000;

  const back = async () => {
    await relinkByVolume(locations);
    if (missingClasses(locations).some((m) => m.holds)) return false;
    return true;
  };
  if (await back()) process.exit(HOLD_RESTART_CODE);

  const classes = missingClasses(locations).filter((m) => m.holds).map((m) => m.id);
  if (!existsSync(holdPath)) {
    writeFileSync(holdPath, JSON.stringify({ since: new Date().toISOString(), reason: "storage missing", classes }), { mode: 0o600 });
  }
  const server = Bun.serve({
    port: Number(process.env.PORT) || 8787,
    fetch: (req, srv) => holdResponse(new URL(req.url), missingClasses(locations), isFromThisMachine(srv.requestIP(req)?.address, req.headers)),
  });
  console.log(`Home is waiting for its storage drive (port ${server.port}).`);

  // The guard that started us is blocked in a synchronous wait and cannot
  // pass a signal on, so follow it out if it dies.
  setInterval(() => {
    if (process.ppid !== parent) process.exit(0);
  }, 500);
  for (;;) {
    await Bun.sleep(interval);
    if (await back()) process.exit(HOLD_RESTART_CODE);
  }
}

/** Removes the hold note once a normal boot has reported it. */
export function clearHoldNote(path: string): void {
  rmSync(path, { force: true });
}

if (import.meta.main) await serve();
