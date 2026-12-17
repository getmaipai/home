// DATA-LOCATION-01b: with records or keys missing, the boot guard waits in a
// database-free server and exits 75 once the folder is back. Real processes,
// throwaway households under a temp dir.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readDataLocation, writeDataLocation, writeFolderMarker } from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { holdResponse, isFromThisMachine, relinkByVolume } from "@/lib/holdMode";
import { resolveLocations } from "@/lib/dataRecord";
import { OPT_OUT_ENV } from "@/lib/instanceLock";

const HOUSEHOLD = "01J9ZZZZZZZZZZZZZZZZZZZZZZ";
const dirs: string[] = [];
const children: Array<ReturnType<typeof Bun.spawn>> = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
    await child.exited;
  }
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function checkout() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "maipai-hold-")));
  dirs.push(base);
  const repo = join(base, "repo");
  const backend = join(repo, "backend");
  mkdirSync(join(backend, "src", "lib"), { recursive: true });
  const source = join(import.meta.dir, "..");
  for (const name of ["bootGuard", "paths", "instanceLock", "dataRecord", "dataClasses", "holdMode", "holdServer"]) {
    copyFileSync(join(source, "src", "lib", `${name}.ts`), join(backend, "src", "lib", `${name}.ts`));
  }
  copyFileSync(join(source, "tsconfig.json"), join(backend, "tsconfig.json"));
  symlinkSync(join(source, "node_modules"), join(backend, "node_modules"), "dir");
  const c = { base, repo, backend, data: join(repo, "data"), record: join(base, "account", "data-location.json") };
  for (const cls of DATA_CLASSES) {
    const root = cls.default.base === "root" ? c.data : c.repo;
    const folder = join(root, ...cls.default.subpath.split("/"));
    mkdirSync(folder, { recursive: true });
    writeFolderMarker(folder, { product: "home", class: cls.id, householdFolderId: HOUSEHOLD, generation: 1 });
  }
  writeDataLocation(c.record, {
    schema: 2,
    productRoot: repo,
    householdFolderId: HOUSEHOLD,
    root: { path: c.data },
    classes: Object.fromEntries(DATA_CLASSES.map((cls) => [cls.id, { path: null, generation: 1 }])),
    writtenAt: new Date().toISOString(),
    writtenBy: "init",
    move: null,
  });
  return c;
}

function freePort(): number {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = server.port!;
  server.stop(true);
  return port;
}

function boot(c: ReturnType<typeof checkout>, port: number) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.MAIPAI_DATA_DIR;
  delete env.MAIPAI_BACKUP_DIR;
  delete env[OPT_OUT_ENV];
  Object.assign(env, {
    MAIPAI_DATA_LOCATION_PATH: c.record,
    MAIPAI_HUB_LOCK_PATH: join(c.base, "account", "hub.lock"),
    MAIPAI_HOLD_INTERVAL_MS: "100",
    PORT: String(port),
  });
  writeFileSync(join(c.backend, "boot.ts"), `import "@/lib/bootGuard"; console.log("APP RAN");`);
  const child = Bun.spawn([process.execPath, "boot.ts"], { cwd: c.backend, env: env as Record<string, string>, stdout: "pipe", stderr: "pipe" });
  children.push(child);
  return child;
}

async function health(port: number): Promise<{ state: string; items: Array<{ id: string; key: string; detail: string }> }> {
  for (let i = 0; i < 100; i++) {
    try {
      return (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { state: string; items: Array<{ id: string; key: string; detail: string }> };
    } catch {
      await Bun.sleep(50);
    }
  }
  throw new Error("hold mode never answered");
}

describe("hold mode", () => {
  for (const id of ["records", "keys"]) {
    test(`a missing ${id} folder waits, creates nothing, and exits 75 when it returns`, async () => {
      const c = checkout();
      const folder = id === "records" ? c.data : join(c.data, id);
      const away = join(c.base, "unplugged");
      renameSync(folder, away);
      const port = freePort();
      const child = boot(c, port);
      const body = await health(port);
      expect(body.state).toBe("waiting_for_storage");
      expect(body.items.map((i) => i.key)).toContain(id);
      expect(body.items[0]!.id).toBe("storage.class_missing");
      expect(body.items.find((i) => i.key === id)!.detail).toContain(folder);
      expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(503);
      expect(existsSync(folder)).toBe(false);
      expect(JSON.parse(readFileSync(join(dirname(c.record), "data-hold.json"), "utf8")).classes).toContain(id);
      renameSync(away, folder);
      expect(await child.exited).toBe(75);
      expect(await new Response(child.stdout as ReadableStream).text()).not.toContain("APP RAN");
    }, 20_000);
  }

  test("a path is shown only to the machine itself", async () => {
    const missing = [{ id: "records", title: "Records", path: "/disk/maipai/data", label: "Big", holds: true }];
    expect(isFromThisMachine("192.0.2.4", new Headers())).toBe(false);
    expect(isFromThisMachine("127.0.0.1", new Headers({ "x-forwarded-for": "192.0.2.4" }))).toBe(false);
    expect(isFromThisMachine("::1", new Headers())).toBe(true);
    const remote = await holdResponse(new URL("http://hub/api/health"), missing, false).text();
    expect(remote).not.toContain("/disk/maipai");
    expect(remote).toContain("Big");
  });

  test("a drive that came back under another name is found by its volume id", async () => {
    const c = checkout();
    const old = join(c.base, "Volumes", "Big", "keys");
    const renamed = join(c.base, "Volumes", "Big 1");
    mkdirSync(renamed, { recursive: true });
    renameSync(join(c.data, "keys"), join(renamed, "keys"));
    const record = readDataLocation(c.record)!;
    record.classes.keys = { path: old, generation: 1, volume: { id: "VOL-1", label: "Big", relativePath: "keys" } };
    writeDataLocation(c.record, record);
    const locations = resolveLocations({ env: { MAIPAI_DATA_LOCATION_PATH: c.record }, repoRoot: c.repo });
    const changed = await relinkByVolume(locations, async (id) => (id === "VOL-1" ? { id, label: "Big", mountPoint: renamed, network: false } : null));
    expect(changed).toBe(true);
    expect(readDataLocation(c.record)!.classes.keys!.path).toBe(join(renamed, "keys"));
  });
});
