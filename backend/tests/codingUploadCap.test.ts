// CODE-09: a file added to a session counts against the same per-person storage cap as a folder copy.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCodingSession } from "@/lib/codingSessions";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { setStorageCapBytes } from "@/lib/codingImport";
import { uploadToWorkspace } from "@/lib/codingUpload";
import { input, owner, startRig } from "./codingRig";

let base = ""; let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); base = mkdtempSync(join(tmpdir(), "code-upcap-")); __setWorkspaceRootForTests(join(base, "coding")); });
afterEach(() => { rig.restore(); setStorageCapBytes(null); __setWorkspaceRootForTests(null); rmSync(base, { recursive: true, force: true }); });
const text = (n: number) => new TextEncoder().encode("x".repeat(n));

describe("upload storage cap", () => {
  test("upload_cap_counts_what_the_person_already_holds", async () => {
    const a = owner(); const s1 = createCodingSession(a, input()); const s2 = createCodingSession(a, input());
    setStorageCapBytes(5000);
    await uploadToWorkspace(a, s1.id, "one.txt", text(3000)); // fits
    const refused = await uploadToWorkspace(a, s2.id, "two.txt", text(3000)).catch((e: Error) => e);
    expect(String((refused as Error).message)).toContain("over your storage cap");
    expect(String((refused as Error).message)).toContain("this file needs");
    // the half-written file is gone and the first person's file is untouched
    expect(existsSync(join(codingWorkspace(a.id, s2.id), "uploads", "two.txt"))).toBe(false);
    expect(readdirSync(join(codingWorkspace(a.id, s1.id), "uploads"))).toEqual(["one.txt"]);
    // the same session's earlier uploads count too
    const same = await uploadToWorkspace(a, s1.id, "again.txt", text(3000)).catch((e: Error) => e);
    expect(String((same as Error).message)).toContain("over your storage cap");
    // a small file that still fits is accepted
    expect((await uploadToWorkspace(a, s2.id, "small.txt", text(1000))).path).toBe("uploads/small.txt");
  });
});
