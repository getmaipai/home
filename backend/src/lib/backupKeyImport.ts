import { BACKUP_KEY_NAME } from "@/lib/backupCrypto";
import { importHexKey } from "@/lib/keystore";

export type BackupKeyErrorCode = "bad-format" | "different-key-present";
export class BackupKeyError extends Error {
  constructor(message: string, readonly code: BackupKeyErrorCode) {
    super(message);
    this.name = "BackupKeyError";
  }
}

export function importBackupKey(input: string): { status: "imported" | "already-present" } {
  try {
    return { status: importHexKey(BACKUP_KEY_NAME, input) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code: BackupKeyErrorCode = /different key is already stored/i.test(message)
      ? "different-key-present"
      : "bad-format";
    throw new BackupKeyError(message, code);
  }
}
