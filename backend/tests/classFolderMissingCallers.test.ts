// DATA-LOCATION-01d: callers of makeDir that run after or beside other work cope with a class folder whose drive is away.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClassUnavailableError } from "@/lib/classFolders";
import { __resetClosedPushKeysForTests, closedPushPublicKey } from "@/lib/closedBrowserPush";
import { enginePrevious, forgetEnginePrevious, rememberEnginePrevious } from "@/lib/enginePrevious";
import { __setClassDirForTests, dataDir } from "@/lib/paths";

const base = mkdtempSync(join(tmpdir(), "maipai-missing-callers-"));
afterEach(() => {
  __setClassDirForTests("records", null);
  __setClassDirForTests("credentials", null);
  __resetClosedPushKeysForTests();
  rmSync(base, { recursive: true, force: true });
});

test("an applied engine update is not failed by a records folder that is away: the note is skipped", () => {
  // The recorded records folder is the test's own data folder, which carries no marker: the same state as a drive that is not connected.
  __setClassDirForTests("records", dataDir, true);
  expect(() => rememberEnginePrevious("missing-drive-engine", "build-1")).not.toThrow();
  expect(() => forgetEnginePrevious("missing-drive-engine")).not.toThrow();
  expect(enginePrevious("missing-drive-engine", null)).toBeNull();
});

test("a push key that could not be saved is not kept: the next ask makes and saves one", () => {
  const dir = join(base, "drive", "credentials");
  __setClassDirForTests("records", join(base, "drive"), true); // the credentials folder sits inside the records folder, whose drive is away
  __setClassDirForTests("credentials", dir);
  __resetClosedPushKeysForTests();
  expect(() => closedPushPublicKey()).toThrow(ClassUnavailableError);
  expect(() => closedPushPublicKey()).toThrow(ClassUnavailableError); // not answered from memory with a pair that was never written
  expect(existsSync(dir)).toBe(false);

  const back = join(base, "back", "credentials");
  __setClassDirForTests("records", null);
  __setClassDirForTests("credentials", back);
  const first = closedPushPublicKey();
  expect(existsSync(join(back, "closed-browser-push-vapid.enc"))).toBe(true);
  __resetClosedPushKeysForTests();
  expect(closedPushPublicKey()).toBe(first); // read back from the file
});
