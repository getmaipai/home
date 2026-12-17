// Home's own structured log file, data/logs/hub.log - the rotation and
// console-mirror logic lives in @maipai/core/src/log now (core-v0.1.0);
// this is just Home's own instance (its data directory, its log name).
//
// DATA-LOCATION-02d: the `logs` class moves with the hub up. Every log file
// Home writes (hub.log and each sidecar's own) goes through a logger that
// follows the class folder: while a move has the folder paused, lines wait in
// memory; on resume they are written to the new folder, then writing goes on
// there. A line is never written into a folder that is being copied.
import { format } from "node:util";
import { createLogger, type Logger } from "@maipai/core/src/log";
import { classFolderMissing } from "@/lib/classFolders";
import { logsDir } from "@/lib/paths";

/** Lines kept per log while the folder is moving; older ones are dropped. */
const MAX_HELD_LINES = 5_000;

let paused = false;
const held = new Map<string, string[]>();
const loggers = new Map<string, { dir: string; logger: Logger }>();
const secrets = new Set<string>();

function loggerFor(name: string): Logger {
  const current = loggers.get(name);
  if (current && current.dir === logsDir) return current.logger;
  const logger = createLogger(logsDir, name);
  for (const secret of secrets) logger.registerSecret(secret);
  loggers.set(name, { dir: logsDir, logger });
  return logger;
}

function write(name: string, line: string): void {
  if (paused) {
    const lines = held.get(name) ?? [];
    lines.push(line);
    if (lines.length > MAX_HELD_LINES) lines.shift();
    held.set(name, lines);
    return;
  }
  // DATA-LOCATION-01e: core's logger makes its folder itself, which would start
  // a second logs folder on the boot disk while the drive is away. Lines written
  // then are dropped from the file (the console still has them).
  if (classFolderMissing(logsDir)) return;
  loggerFor(name).appendLine(line);
}

/** A logger for `<logs>/<name>.log` that follows the logs folder. */
export function followingLogger(name: string): Logger {
  return {
    appendLine: (line) => write(name, line),
    registerSecret: (secret) => {
      if (!secret) return;
      secrets.add(secret);
      for (const { logger } of loggers.values()) logger.registerSecret(secret);
    },
    redact: (value) => {
      if (!classFolderMissing(logsDir)) return loggerFor(name).redact(value);
      return [...secrets].reduce((text, secret) => text.replaceAll(secret, "[redacted]"), value);
    },
    installConsoleMirror: () => installMirror(name),
    installFatalErrorHandlers: (shutdown) => installFatal(name, shutdown),
  };
}

function installMirror(name: string): void {
  const key = `__maipaiConsoleMirror_${name}`;
  const state = globalThis as typeof globalThis & Record<string, boolean | undefined>;
  if (state[key]) return;
  state[key] = true;
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[method].bind(console) as (...args: unknown[]) => void;
    console[method] = (...args: unknown[]) => {
      original(...args);
      write(name, format(...args));
    };
  }
}

function installFatal(name: string, shutdown: () => Promise<void> = async () => {}): void {
  const key = `__maipaiFatalHandlers_${name}`;
  const state = globalThis as typeof globalThis & Record<string, boolean | undefined>;
  if (state[key]) return;
  state[key] = true;
  const exitAfterLogging = async (kind: string, error: unknown): Promise<void> => {
    // A fatal error writes straight away, even mid-move: the process ends.
    paused = false;
    write(name, `[fatal] ${kind}: ${error instanceof Error ? (error.stack ?? error.message) : format(error)}`);
    write(name, `${name} exiting`);
    await shutdown();
    process.exit(1);
  };
  process.on("uncaughtException", (error) => void exitAfterLogging("uncaughtException", error));
  process.on("unhandledRejection", (error) => void exitAfterLogging("unhandledRejection", error));
}

/** The logs folder is about to move: hold every line in memory. */
export function pauseLogFiles(): void {
  paused = true;
}

/** The logs folder is in place (old or new): write what was held, then go on. */
export function resumeLogFiles(): void {
  paused = false;
  const pending = [...held];
  held.clear();
  for (const [name, lines] of pending) for (const line of lines) write(name, line);
}

const hub = followingLogger("hub");
export const appendLogLine = hub.appendLine;
export const installConsoleFileMirror = hub.installConsoleMirror;
export const installFatalErrorHandlers = hub.installFatalErrorHandlers;
