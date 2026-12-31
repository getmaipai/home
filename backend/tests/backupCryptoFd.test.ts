// The backup's encrypt and decrypt must close what they open. A write stream left open here leaked one descriptor per backed-up or restored file
// until the process could no longer start anything: on macOS posix_spawn answers EBADF once descriptors pass 10240, so every sandboxed
// package and engine stopped starting until a restart.
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptFile, encryptFile } from "@/lib/backupCrypto";

const openDescriptors = (): number => readdirSync("/dev/fd").length;

test("encrypting and decrypting many files leaves no descriptor open", async () => {
  const dir = mkdtempSync(join(tmpdir(), "maipai-backup-fd-"));
  try {
    const plain = join(dir, "plain");
    writeFileSync(plain, "a household file");
    const before = openDescriptors();
    for (let i = 0; i < 50; i++) {
      await encryptFile(plain, join(dir, `${i}.enc`));
      await decryptFile(join(dir, `${i}.enc`), join(dir, `${i}.out`));
    }
    expect(openDescriptors() - before).toBeLessThan(10);
    expect(readFileSync(join(dir, "49.out"), "utf8")).toBe("a household file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
