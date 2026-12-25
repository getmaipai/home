// The two ports the installed app uses, in one place. The installer
// (scripts/install.sh) picks them, writes them into the Home service as
// PORT and MAIPAI_STACK_PORT, and every check here reads them back, so a
// moved port is moved everywhere. The defaults are unchanged.
export const DEFAULT_HOME_PORT = 3000;
export const DEFAULT_STACK_PORT = 8770;

function validPort(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

/** Home's own port: PORT from the service, else 3000. */
export function homePort(env: NodeJS.ProcessEnv = process.env): number {
  return validPort(env.PORT) ?? DEFAULT_HOME_PORT;
}

/** The local Stack's port: MAIPAI_STACK_PORT from the service, else 8770. */
export function stackPort(env: NodeJS.ProcessEnv = process.env): number {
  return validPort(env.MAIPAI_STACK_PORT) ?? DEFAULT_STACK_PORT;
}

export function defaultStackBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `http://127.0.0.1:${stackPort(env)}`;
}

/** The data directory the installed app uses. */
export const LIVE_DATA_DIR = "/usr/local/maipai-home/data";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);

/**
 * Refuses a local Stack URL that points at the live install while Home runs
 * from another data directory. A dev Home on a scratch data dir would otherwise
 * talk to the installed Stack and write into its data.
 */
export function assertStackUrlAllowed(
  url: string,
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  codeDir: string = import.meta.dir,
): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (!LOCAL_HOSTS.has(parsed.hostname)) return;
  const port = parsed.port === "" ? null : Number(parsed.port);
  if (port !== stackPort(env)) return;
  if (dataDir === LIVE_DATA_DIR) return;
  // A live hub whose records folder was moved by the location record still runs from the install folder with no MAIPAI_DATA_DIR.
  if (!env.MAIPAI_DATA_DIR && codeDir.startsWith("/usr/local/maipai-home/")) return;
  if (env.MAIPAI_ALLOW_LIVE_STACK === "1") return;
  throw new Error(
    `engines.stack.url ${url} points at the live Stack while this Home uses data dir ${dataDir}. ` +
      `Set engines.stack.url to a Stack for this data dir, or set MAIPAI_ALLOW_LIVE_STACK=1 to use the live one anyway.`,
  );
}
