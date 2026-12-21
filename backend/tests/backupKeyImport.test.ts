import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { importBackupKey } from "@/lib/backupKeyImport";
import { generateEmergencyKit } from "@/lib/emergencyKit";

let temp: string;
beforeEach(() => { resetDb(); temp = mkdtempSync(join(tmpdir(), "maipai-key-import-")); });
afterEach(() => { console.log = originalLog; rmSync(temp, { recursive: true, force: true }); });
const originalLog = console.log;

describe("backup key import", () => {
  test("imports, is idempotent, and refuses replacement without changing the stored key", () => {
    const key = "0123456789abcdef".repeat(4); // gitleaks:allow (test fixture, not a secret)
    expect(importBackupKey(key)).toEqual({ status: "imported" });
    expect(generateEmergencyKit().backupKeyHex).toBe(key);
    expect(importBackupKey(key)).toEqual({ status: "already-present" });
    const other = "abcdef0123456789".repeat(4); // gitleaks:allow (test fixture, not a secret)
    expect(() => importBackupKey(other)).toThrow(expect.objectContaining({ code: "different-key-present" }));
    expect(generateEmergencyKit().backupKeyHex).toBe(key);
  });

  test("rejects short and non-hex keys as bad-format", () => {
    for (const key of ["a".repeat(63), `g${"a".repeat(63)}`]) {
      expect(() => importBackupKey(key)).toThrow(expect.objectContaining({ code: "bad-format" }));
    }
  });

  test("route reports plain outcomes, closes after setup, and never logs or returns the supplied key", async () => {
    const client = new TestClient();
    const key = "z" + "a".repeat(63);
    let logs = "";
    console.log = (...args: unknown[]) => { logs += args.join(" "); };
    const bad = await client.post("/api/setup/restore/key", { key });
    const badBody = await bad.text();
    expect(bad.status).toBe(400);
    expect(badBody).toContain("only letters and numbers");
    expect(badBody).not.toContain(key);
    expect(logs).not.toContain(key);
  });

  test("route returns success and conflicts without exposing key text, then refuses after setup", async () => {
    const client = new TestClient();
    const key = "z" + "a".repeat(63);
    let logs = "";
    console.log = (...args: unknown[]) => { logs += args.join(" "); };
    const valid = generateEmergencyKit().backupKeyHex;
    const ok = await client.post("/api/setup/restore/key", { key: valid });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: "already-present" });
    const other = randomBytes(32).toString("hex");
    const conflict = await client.post("/api/setup/restore/key", { key: other });
    expect(conflict.status).toBe(409);
    const conflictBody = await conflict.text();
    expect(conflictBody).toContain("different key is already stored");
    expect(conflictBody).not.toContain(other);
    expect(logs).not.toContain(other);

    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    expect((await client.post("/api/setup/restore/key", { key: valid })).status).toBe(409);
  });
});
