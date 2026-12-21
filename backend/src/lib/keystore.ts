// Home's own keystore instance: one keychain/file store rooted at
// data/keys, namespaced "maipai-home" so it never collides with another
// product's keystore entries in the same login keychain. The actual
// keychain/DPAPI/file logic lives in @maipai/core/src/keystore now
// (core-v0.1.0); this file is just Home's own instantiation of it.
import { join } from "node:path";
import { createKeystore } from "@maipai/core/src/keystore";
import { assertClassFolder } from "@/lib/classFolders";
import { classDir } from "@/lib/paths";

const keystore = createKeystore({ keysDir: classDir("keys"), appId: "maipai-home" });

/** Never mints into a `keys` folder whose drive is missing: a replacement key
 * would leave every secret made with the real one unreadable. */
export function getOrCreateHexKey(...args: Parameters<typeof keystore.getOrCreateHexKey>): string {
  assertClassFolder(join(classDir("keys"), args[0]));
  return keystore.getOrCreateHexKey(...args);
}
export function importHexKey(...args: Parameters<typeof keystore.importHexKey>): ReturnType<typeof keystore.importHexKey> {
  assertClassFolder(join(classDir("keys"), args[0]));
  return keystore.importHexKey(...args);
}
export const markKeychainProvisioned = keystore.markKeychainProvisioned;
export const wasKeychainProvisioned = keystore.wasKeychainProvisioned;
export { KeystoreUnavailableError, KeystoreProtectionFailedError } from "@maipai/core/src/keystore";
