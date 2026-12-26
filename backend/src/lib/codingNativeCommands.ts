// P2 item 11: the outside agent's own slash commands (/review, /init, /compact and the person's own skills). The ACP adapter lists them in an
// `available_commands_update` session update; Home keeps the latest list per session in memory only, because the names and descriptions come from
// the person's own skills and settings: they are never written to the database, the trail or a log. A restart forgets them until the next turn.
export interface NativeCommand { name: string; description: string; hint: string | null }
export interface NativeCommandView extends NativeCommand { /** True when Home has a command of the same name: Home's wins in the composer, so the composer hides this one. */ home_owns_name: boolean }

/** Home's own composer commands (the Code thread today, plus plan G's /mode, /model, /stop, /new and /plan). On a name clash Home's command runs, never the agent's. */
export const HOME_COMMANDS: readonly string[] = ["compact", "todo", "status", "mode", "model", "stop", "new", "plan"];
/** Commands that change the person's sign-in. Home's credentials center owns sign-in, so the agent's own never reach the composer or the adapter. */
const NEVER_OFFERED = new Set(["login", "logout"]);
const NAME = /^[$A-Za-z0-9][A-Za-z0-9:_.-]{0,79}$/;
const MAX_COMMANDS = 300;
const MAX_SESSIONS = 500;

const lists = new Map<string, NativeCommand[]>();

/** Reads one `available_commands_update` and keeps the sanitized list for the session. Anything that is not a list of named commands is ignored. */
export function recordNativeCommands(sessionId: string, update: Record<string, any> | null | undefined): void {
  if (!update || update.sessionUpdate !== "available_commands_update" || !Array.isArray(update.availableCommands)) return;
  const seen = new Set<string>(); const out: NativeCommand[] = [];
  for (const raw of update.availableCommands) {
    if (out.length >= MAX_COMMANDS) break;
    const name = typeof raw?.name === "string" ? raw.name.replace(/^\//, "") : "";
    if (!NAME.test(name) || NEVER_OFFERED.has(name.toLowerCase()) || seen.has(name)) continue;
    seen.add(name);
    const hint = typeof raw.input?.hint === "string" && raw.input.hint.trim() ? raw.input.hint.trim().slice(0, 120) : null;
    out.push({ name, description: typeof raw.description === "string" ? raw.description.trim().slice(0, 300) : "", hint });
  }
  lists.delete(sessionId); lists.set(sessionId, out);
  while (lists.size > MAX_SESSIONS) lists.delete(lists.keys().next().value as string);
}

export const nativeCommandsOf = (sessionId: string): NativeCommand[] => lists.get(sessionId) ?? [];
export const forgetNativeCommands = (sessionId: string): void => { lists.delete(sessionId); };
export function __resetNativeCommandsForTests(): void { lists.clear(); }

const isHomeName = (name: string): boolean => HOME_COMMANDS.includes(name.toLowerCase());
export const nativeCommandViews = (sessionId: string): NativeCommandView[] => nativeCommandsOf(sessionId).map((c) => ({ ...c, home_owns_name: isHomeName(c.name) }));

/** The command a message starts with ("/review the diff" gives "review"), or null for a plain message. */
export function leadingCommandOf(message: string): string | null {
  const match = /^\/([^\s/]+)(?:\s|$)/.exec(message);
  return match ? match[1]! : null;
}

/** True when the message starts with one of the agent's own listed commands that Home does not own: the text then goes to the adapter exactly as typed. */
export function isNativeCommandMessage(sessionId: string, message: string): boolean {
  const name = leadingCommandOf(message);
  return !!name && !isHomeName(name) && nativeCommandsOf(sessionId).some((c) => c.name === name);
}

/** The prompt text for a turn. Home's earlier-thread summary goes in front of a plain message, never in front of a command: the adapter only runs a command when the text starts with it. */
export function promptFor(sessionId: string, context: string, message: string): string {
  if (isNativeCommandMessage(sessionId, message)) return message;
  // After a hub restart the list is empty until the adapter lists its commands again: a leading /word then still goes unchanged, so a first "/review" on an old session is not run as prose.
  // Home's own names and the sign-in commands (Home's credentials center owns them) keep the prefix.
  const name = leadingCommandOf(message);
  if (name && nativeCommandsOf(sessionId).length === 0 && !isHomeName(name) && !NEVER_OFFERED.has(name.toLowerCase())) return message;
  return `${context}${message}`;
}
