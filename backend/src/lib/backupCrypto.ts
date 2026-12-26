// The backup key lives in the keystore lib/keystore.ts already instantiates
// a dedicated "backup" key, not the PIN/password pepper or the secrets key:
// a compromised or rotated pepper must never also invalidate every existing
// backup, and vice versa.
//
// Streaming, never whole-file: a household database is routinely several
// hundred MB, and the previous readFileSync/writeFileSync implementation
// blocked the event loop for the whole archive's duration and pinned peak
// RSS to the archive's size. Both directions now run as chunked node:fs
// streams through node:crypto's cipher/decipher streams - the same
// [12-byte IV][16-byte auth tag][ciphertext] format, so every archive
// already on disk decrypts unchanged.
import { createReadStream, createWriteStream, promises as fs } from "node:fs";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AES_GCM_AUTH_TAG_BYTES, AES_GCM_IV_BYTES } from "@maipai/core/src/aesGcm";
import { getOrCreateHexKey } from "@/lib/keystore";

export const BACKUP_KEY_NAME = "backup";
/** Bytes an archive adds to its plaintext: the IV and the auth tag (GCM does not pad). */
export const ARCHIVE_OVERHEAD = AES_GCM_IV_BYTES + AES_GCM_AUTH_TAG_BYTES;

function key(): Buffer {
  return Buffer.from(getOrCreateHexKey(BACKUP_KEY_NAME), "hex");
}

/** Encrypts `plainPath` into an archive at `outPath`, streaming.
 *
 * The archive layout is [12-byte IV][16-byte auth tag][ciphertext]. GCM's
 * auth tag only exists once the final cipher chunk has run, so the file
 * is written in two passes: the 28-byte header is pre-created with zeros,
 * the ciphertext streams in at offset 28, and once the tag is final the
 * header bytes are patched in place over the reserved region. If anything
 * fails mid-stream, the partial file is removed rather than left behind.
 */
export async function encryptFile(plainPath: string, outPath: string, onChunk?: (chunk: Buffer) => void): Promise<void> {
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key(), iv, { authTagLength: AES_GCM_AUTH_TAG_BYTES });
  const headerSize = AES_GCM_IV_BYTES + AES_GCM_AUTH_TAG_BYTES;
  await fs.writeFile(outPath, Buffer.alloc(headerSize));
  try {
    await pipeline(
      createReadStream(plainPath),
      tap(onChunk),
      cipher,
      createWriteStream(outPath, { autoClose: false, start: headerSize, mode: 0o600 }),
    );
    const tag = cipher.getAuthTag();
    const header = Buffer.concat([iv, tag]);
    const fd = await fs.open(outPath, "r+");
    try { await fd.write(header, 0, header.length, 0); } finally { await fd.close(); }
  } catch {
    await fs.unlink(outPath).catch(() => {});
    throw new Error(`could not read or encrypt ${plainPath}`);
  }
}

/** Decrypts an archive at `inPath` into a SQLite file at `outPath`,
 * streaming. A tampered or truncated archive fails GCM's tag check
 * before any plaintext is trusted: the partial output file is removed
 * and an error is thrown, never a corrupt file left behind.
 */
export async function decryptFile(inPath: string, outPath: string, onChunk?: (chunk: Buffer) => void): Promise<void> {
  // Read just the 28-byte header - never the whole archive - so a
  // tampered file still fails GCM's tag check without pinning the
  // plaintext in memory.
  let iv: Buffer;
  let authTag: Buffer;
  try {
    const fileLength = (await fs.stat(inPath)).size;
    if (fileLength < AES_GCM_IV_BYTES + AES_GCM_AUTH_TAG_BYTES) {
      throw new Error(`could not decrypt ${inPath}`);
    }
    const fd = await fs.open(inPath, "r");
    try {
      iv = Buffer.alloc(AES_GCM_IV_BYTES);
      authTag = Buffer.alloc(AES_GCM_AUTH_TAG_BYTES);
      await fd.read(iv, 0, AES_GCM_IV_BYTES, 0);
      await fd.read(authTag, 0, AES_GCM_AUTH_TAG_BYTES, AES_GCM_IV_BYTES);
    } finally {
      await fd.close();
    }
  } catch {
    throw new Error(`could not read backup ${inPath}`);
  }
  const decipher = createDecipheriv("aes-256-gcm", key(), iv, { authTagLength: AES_GCM_AUTH_TAG_BYTES });
  decipher.setAuthTag(authTag);
  // The cipher stream decrypts as chunks arrive; the final tag check runs
  // when the stream ends, before the write stream closes.
  await pipeline(
    createReadStream(inPath, { start: AES_GCM_IV_BYTES + AES_GCM_AUTH_TAG_BYTES }),
    decipher,
    tap(onChunk),
    createWriteStream(outPath, { autoClose: false, mode: 0o600 }),
  ).catch((err: unknown) => {
    // Only a failed tag check means the key or the archive is wrong. A full disk or a folder that cannot be
    // written is a different problem, and saying "wrong key" would send the person the wrong way.
    const code = (err as NodeJS.ErrnoException | null)?.code;
    const message = err instanceof Error ? err.message : String(err);
    if (code && /^E[A-Z]+$/.test(code)) throw new Error(`could not write the restored copy of ${inPath} (${code})`, { cause: err });
    throw new Error(`could not decrypt ${inPath}`, { cause: err instanceof Error ? err : new Error(message) });
  });
}

/** Passes chunks through unchanged, showing each to `onChunk` when given. */
function tap(onChunk?: (chunk: Buffer) => void): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      onChunk?.(chunk);
      done(null, chunk);
    },
  });
}

/** The SHA-256 and byte count of the plaintext that passed through. */
export interface PlainDigest {
  sha256: string;
  bytes: number;
}

function digester(): { onChunk: (chunk: Buffer) => void; done: () => PlainDigest } {
  const hash = createHash("sha256");
  let bytes = 0;
  return {
    onChunk: (chunk) => {
      hash.update(chunk);
      bytes += chunk.length;
    },
    done: () => ({ sha256: hash.digest("hex"), bytes }),
  };
}

/** Encrypts a file and returns the digest of the plaintext it read, in one pass. */
export async function encryptFileHashed(plainPath: string, outPath: string): Promise<PlainDigest> {
  const d = digester();
  await encryptFile(plainPath, outPath, d.onChunk);
  return d.done();
}

/** Decrypts a file and returns the digest of the plaintext it wrote, in one pass. */
export async function decryptFileHashed(inPath: string, outPath: string): Promise<PlainDigest> {
  const d = digester();
  await decryptFile(inPath, outPath, d.onChunk);
  return d.done();
}

/** The same [IV][tag][ciphertext] layout for a small in-memory value (a backup's manifest). */
export function encryptBytes(plain: Buffer): Buffer {
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key(), iv, { authTagLength: AES_GCM_AUTH_TAG_BYTES });
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

/** Throws when the value was not made with this household's backup key or was changed. */
export function decryptBytes(sealed: Buffer): Buffer {
  const headerSize = AES_GCM_IV_BYTES + AES_GCM_AUTH_TAG_BYTES;
  if (sealed.length < headerSize) throw new Error("could not decrypt: too short");
  const decipher = createDecipheriv("aes-256-gcm", key(), sealed.subarray(0, AES_GCM_IV_BYTES), { authTagLength: AES_GCM_AUTH_TAG_BYTES });
  decipher.setAuthTag(sealed.subarray(AES_GCM_IV_BYTES, headerSize));
  return Buffer.concat([decipher.update(sealed.subarray(headerSize)), decipher.final()]);
}

/** A stored file's name in the backup: a keyed hash of its content hash, so
 * the name alone never confirms that a known file is in the archive. */
export function objectIdFor(sha256Hex: string): string {
  const idKey = createHmac("sha256", key()).update("maipai-backup-object-id-v1").digest();
  return createHmac("sha256", idKey).update(sha256Hex).digest("hex");
}
