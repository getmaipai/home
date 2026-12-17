// What a person is told when the operating system refuses MaiPai a folder.
// macOS privacy protection refuses a background program a removable or network
// drive with EPERM until it has Full Disk Access; every other refusal is an
// ordinary folder permission.

export interface AccessSeams {
  /** Test seam for reading a folder. */
  readDir?: (path: string) => string[];
  /** Test seam for `process.platform`. */
  platform?: NodeJS.Platform;
}

const COPY = {
  macPrivacy: /*i18n*/ { id: "folderAccess.macPrivacy", message: "MaiPai is not allowed to use {path} because macOS privacy protection blocks it. On the Mac that runs MaiPai, open System Settings > Privacy & Security > Full Disk Access, press +, press Command-Shift-G, enter {program}, and switch it on. Then restart the Mac and try again." },
  refused: /*i18n*/ { id: "folderAccess.refused", message: "MaiPai is not allowed to use {path}. Give the account MaiPai runs as permission to read and change that folder, or choose another folder, then try again." },
};

export function isAccessError(err: unknown): err is NodeJS.ErrnoException {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "EPERM" || code === "EACCES";
}

/** The plain sentence for an EPERM or EACCES. `fallbackPath` names the folder
 * when the error itself names none. */
export function accessMessage(err: NodeJS.ErrnoException, fallbackPath: string, seams: AccessSeams = {}): string {
  const line = err.code === "EPERM" && (seams.platform ?? process.platform) === "darwin" ? COPY.macPrivacy : COPY.refused;
  const values: Record<string, string> = { path: err.path ?? fallbackPath, program: process.execPath };
  return line.message.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}
