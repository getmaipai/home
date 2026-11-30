import { afterEach, describe, expect, test } from "bun:test";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import { syncStackDeclaredFolders, homeDeclaration } from "@/lib/storage";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { classDir } from "@/lib/paths";
import type { StackClient } from "@/lib/stack/client";

afterEach(() => __resetStackEngineForTests());

describe("STORAGE-DECLARED-02: Home declares its folders to the Stack", () => {
  test("the declaration comes from the data classes: one folder per class, backups classes as kind backups", () => {
    const d = homeDeclaration();
    expect(d.owner).toBe("home");
    expect(d.folders.map((f) => f.id).sort()).toEqual(DATA_CLASSES.map((c) => c.id).sort());
    for (const f of d.folders) expect(f.path).toBe(classDir(f.id));
    expect(d.folders.filter((f) => f.kind === "backups").map((f) => f.id).sort()).toEqual(["backups", "received-backups"]);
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
