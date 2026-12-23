// INTEG-P5 (design section 3.3): the generic storage seam every storage backend plugs into. One adapter per household
// storage box: its volumes, disks, system summary and recent alerts. Bytes are plain numbers; percent is whole. A method
// may answer with a `{problem}` object instead of rows when the backend refused the call (F6: a non-admin login is
// refused the storage API); the tool turns that into one plain sentence.
export type Volume = { name: string; totalBytes: number; usedBytes: number; freeBytes: number; percent: number; status: string };
export type Disk = { name: string; model: string; status: string };
export type StorageSystem = { model: string; version: string; uptimeSeconds: number };
export type StorageAlert = { severity: string; message: string };
export type StorageProblem = { problem: string };

export interface StorageAdapter {
  volumes(): Promise<Volume[] | StorageProblem>;
  disks(): Promise<Disk[] | StorageProblem>;
  system(): Promise<StorageSystem | StorageProblem>;
  alerts(): Promise<StorageAlert[] | StorageProblem>;
}

/** True when the value is a `{problem}` refusal rather than rows. */
export function isStorageProblem(value: unknown): value is StorageProblem {
  return typeof value === "object" && value !== null && typeof (value as StorageProblem).problem === "string";
}
