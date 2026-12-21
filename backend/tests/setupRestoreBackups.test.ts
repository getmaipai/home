import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { backupDir, dataDir } from "@/lib/paths";
import { cancelPendingRestore, pendingRestore, runBackup } from "@/lib/backup";
import { getOrCreateHexKey } from "@/lib/keystore";

function clearBackups() {
  mkdirSync(backupDir, { recursive: true });
  for (const name of readdirSync(backupDir)) rmSync(join(backupDir, name), { recursive: true, force: true });
}
beforeEach(() => { resetDb(); clearBackups(); cancelPendingRestore(); });

describe("setup restore backups", () => {
  test("lists empty and received backups without exposing paths", async () => {
    const client = new TestClient();
    expect(await (await client.get("/api/setup/restore/backups")).json()).toEqual([]);
    const info = await runBackup();
    const rows = await (await client.get("/api/setup/restore/backups")).json() as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({ filename: info.filename, bytes: info.bytes });
    expect(rows[0]).toHaveProperty("createdAt");
    expect(JSON.stringify(rows)).not.toContain(backupDir);
  });

  test("uploads raw bytes and refuses a duplicate name and unsafe names", async () => {
    const client = new TestClient();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const put = (name: string, body = bytes) => client.putStream(`/api/setup/restore/backups/${encodeURIComponent(name)}`, new ReadableStream({ start(c) { c.enqueue(body); c.close(); } }), "application/octet-stream");
    expect((await put("received.db.enc")).status).toBe(201);
    expect(new Uint8Array(await Bun.file(join(backupDir, "received.db.enc")).arrayBuffer())).toEqual(bytes);
    expect((await put("received.db.enc")).status).toBe(409);
    for (const name of ["../x", "a/b", "wrong.zip"]) expect((await put(name)).status).toBe(400);
  });

  test("stages a real encrypted backup with the imported key and gives a plain wrong-key error", async () => {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const info = await runBackup();
    resetDb();
    const source = join(backupDir, info.filename);
    const copyName = "received.db.enc";
    writeFileSync(join(backupDir, copyName), new Uint8Array(await Bun.file(source).arrayBuffer()));
    const key = getOrCreateHexKey("backup");
    // Corrupt the authenticated header to simulate a key from another emergency kit.
    const corrupt = new Uint8Array(await Bun.file(source).arrayBuffer()); corrupt[0] = corrupt[0]! ^ 0xff;
    writeFileSync(join(backupDir, copyName), corrupt);
    const wrong = await new TestClient().post("/api/setup/restore/stage", { filename: copyName });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: "That key does not open this backup. Check the emergency kit key and try again." });
    expect(pendingRestore()).toBeNull();
    expect(key).toHaveLength(64);
    writeFileSync(join(backupDir, copyName), new Uint8Array([0, 1, 2, 3]));
    const malformed = await new TestClient().post("/api/setup/restore/stage", { filename: copyName });
    expect(((await malformed.json()) as { error: string }).error).toBe("That key does not open this backup. Check the emergency kit key and try again.");
    writeFileSync(join(backupDir, copyName), new Uint8Array(await Bun.file(source).arrayBuffer()));
    const right = await new TestClient().post("/api/setup/restore/stage", { filename: copyName });
    const responseBody = await right.json() as { pending: { stagedByPersonId: string }; next: string };
    expect(right.status).toBe(200);
    expect(responseBody.pending.stagedByPersonId).toBe("setup");
    expect(responseBody.next).toBe("Restart Home to finish.");
    expect(pendingRestore(dataDir)?.filename).toBe(copyName);
    cancelPendingRestore();
  });

  test("the list, upload and stage routes close after setup", async () => {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const client = new TestClient();
    expect((await client.get("/api/setup/restore/backups")).status).toBe(409);
    expect((await client.request("/api/setup/restore/backups/x.db.enc", { method: "PUT", body: new Uint8Array([1]) })).status).toBe(409);
    expect((await client.post("/api/setup/restore/stage", { filename: "x.db.enc" })).status).toBe(409);
  });
});
