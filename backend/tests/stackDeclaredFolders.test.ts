import { afterEach, describe, expect, test } from "bun:test";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import { syncStackDeclaredFolders, homeDeclaration, startStackDeclaredFoldersSync, BOOT_RETRY_MS } from "@/lib/storage";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { classDir } from "@/lib/paths";
import type { StackClient } from "@/lib/stack/client";

afterEach(() => __resetStackEngineForTests());

describe("STORAGE-DECLARED-02: Home declares its folders to the Stack", () => {
  test("the declaration comes from the data classes, within the Stack's 20-folder limit, with no folder inside another of the same kind", () => {
    const d = homeDeclaration();
    expect(d.owner).toBe("home");
    expect(d.folders.length).toBeLessThanOrEqual(20);
    const known = new Set(DATA_CLASSES.map((c) => c.id));
    for (const f of d.folders) { expect(known.has(f.id)).toBe(true); expect(f.path).toBe(classDir(f.id)); expect(f.label.length).toBeLessThanOrEqual(60); }
    for (const f of d.folders) for (const g of d.folders) if (f !== g && f.kind === g.kind) expect(f.path.startsWith(g.path.replace(/\/$/, "") + "/")).toBe(false);
    expect(d.folders.filter((f) => f.kind === "backups").map((f) => f.id).sort()).toEqual(["backups", "received-backups"]);
    expect(d.folders.some((f) => f.id === "records" && f.kind === "data")).toBe(true);
  });

  test("sync sends it through the Stack client; an old Stack (404) or a down Stack never throws", async () => {
    const sent: unknown[] = [];
    __setStackClientForTests({ declareFolders: async (b: unknown) => { sent.push(b); return {}; } } as unknown as StackClient);
    expect(await syncStackDeclaredFolders()).toBe(true);
    expect((sent[0] as { owner: string }).owner).toBe("home");
    __setStackClientForTests({ declareFolders: async () => { throw new Error("404"); } } as unknown as StackClient);
    expect(await syncStackDeclaredFolders()).toBe(false);
    __setStackClientForTests({} as unknown as StackClient);
    expect(await syncStackDeclaredFolders()).toBe(false);
  });
});

describe("boot retry", () => {
  test("a failed first send is retried after 15 s, 1 min and 5 min, and stops once it lands", async () => {
    expect(BOOT_RETRY_MS).toEqual([15_000, 60_000, 300_000]);
    let calls = 0; const waits: number[] = [];
    __setStackClientForTests({ declareFolders: async () => { if (++calls < 3) throw new Error("down"); return {}; } } as unknown as StackClient);
    await startStackDeclaredFoldersSync(async (ms) => { waits.push(ms); });
    expect(calls).toBe(3);
    expect(waits).toEqual([15_000, 60_000]);
  });
});
