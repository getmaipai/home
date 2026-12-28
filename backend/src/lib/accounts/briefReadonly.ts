// BRIEF-READONLY-01: the read-only account brief profile. A brief is a short note an adult gets in their own chat,
// built by a turn that may only look, never touch: the allowlist below is enforced in code at the tool (mailTool.ts
// and calendarTool.ts ask isReadonlyBrief/briefVerbAllowed), not left to the model's good behaviour. Adults only,
// a Stack engine only, its own conversation that starts with both taint bits set before the first turn, exactly one
// notification.
//
// That one notice goes in app always, and through Telegram too once the adult has turned `notifications.brief.ready.telegram`
// on and linked their own chat id: lib/notifications.ts's resolveChannelsFor() picks the channels from those two settings and
// repeats the adult check itself. This module never sends anything, so the choice stays entirely with the notifier it is handed.
//
// The morning note's scheduler is morningNote.ts (MN1): a per-person switch, dark until the model is marked for unattended turns.
// This file injects everything it touches (no db, no network): the wiring hands in the engine check, the
// conversation store, the taint writer, the turn runner and the notifier.
import { BRIEF_TOOLS, deliverBrief, parseBriefOutput, type BriefAuditRow } from "./briefQuiet";
import { isAdultBand } from "@/lib/audience";

/** The verbs a read-only brief may use, per tool. Anything else, including every write, is refused at the tool. */
export const BRIEF_READ_VERBS = { mail: ["search", "read"], mail_lists: ["senders", "vips"], calendar: ["list", "free"] } as const;

/** The roles a brief is for: a grown-up of the house. A teen, child, guest or unknown role never gets one. */
const BRIEF_ROLES = ["owner", "admin", "adult"] as const;

/** True only when this tool/action pair is on the read allowlist; an unknown, missing tool or action is false. */
export function briefVerbAllowed(tool: string | undefined, action: string | undefined): boolean {
  if (tool === undefined || action === undefined) return false;
  const verbs: readonly string[] | undefined = tool === "mail" ? BRIEF_READ_VERBS.mail : tool === "mail_lists" ? BRIEF_READ_VERBS.mail_lists : tool === "calendar" ? BRIEF_READ_VERBS.calendar : undefined;
  return verbs === undefined ? false : verbs.includes(action);
}

/** Who may have a brief: role owner, admin or adult, and only over the adult band. */
export function briefPersonAllowed(person: { role: string; band: string }): boolean {
  return (BRIEF_ROLES as readonly string[]).includes(person.role) && isAdultBand(person.band);
}

/** The runs marked read-only by this module; a plain WeakSet so a run object carries the flag with no field on it. */
const readonlyBriefRuns = new WeakSet<object>();

/** Mark this run as a read-only brief run; the tools refuse anything off the allowlist for it. */
export function markReadonlyBrief(run: object): void {
  readonlyBriefRuns.add(run);
}

/** Whether this run is a read-only brief run. False for any other run object. */
export function isReadonlyBrief(run: object): boolean {
  // A turn carries the flag on its own state (`background.readonlyBrief`), so a copied state object cannot lose the lock.
  return readonlyBriefRuns.has(run) || (run as { background?: { readonlyBrief?: boolean } }).background?.readonlyBrief === true;
}

export type BriefPerson = { id: string; role: string; band: string };
export type BriefTrigger = { kind: "schedule" | "mail"; messageRef?: string };
/** The gate handed to the turn runner: same allowlist the tools enforce, as a question. */
export type BriefGate = (tool: string | undefined, action: string | undefined) => boolean;

/** Everything a brief needs, injected: this module opens no db connection and makes no network call itself. */
export type BriefDeps = {
  /** Whether this Home runs on a Stack engine; a brief is a Stack-only feature. */
  engineIsStack(): boolean;
  createConversation(personId: string): Promise<string>;
  /** Set the taint bits on the brief's own conversation before its first turn. */
  markTaint(conversationId: string, bits: { untrusted?: boolean; private?: boolean }): void;
  /** An unattended turn may never park an ask (askAllowed: false) and only names the brief tools. */
  runTurn(input: { conversationId: string; person: BriefPerson; gate: BriefGate; run: object; askAllowed: false; tools: readonly string[] }): Promise<{ text: string }>;
  notify(typeId: string, vars: Record<string, string>, personId: string): Promise<void>;
  openLoops?(personId: string): Promise<Array<{ text: string; due_at: string | null }>> | Array<{ text: string; due_at: string | null }>;
  waitingErrands?(personId: string): Promise<Array<{ text: string }>> | Array<{ text: string }>;
  calendarClashes?(personId: string): Promise<Array<{ text: string }>> | Array<{ text: string }>;
  /** What the tools did in this run and what policy decided; none wired means no rows. */
  auditRows?(conversationId: string): Promise<BriefAuditRow[]>;
  /** A second sender a caller may wire for its own reasons; this module never calls it, so the notice above rides whatever
   * channels the notifier resolves. */
  sendTelegram?(): Promise<void>;
};

export type BriefResult =
  | { status: "skipped"; reason: "not_adult" | "engine_not_stack" }
  | { status: "ran"; conversationId: string; channels: readonly string[]; notified: boolean }
  | { status: "failed" }
  | { status: "disabled" };

/** One brief: own chat, both taint bits set before the turn, one notice on the channels the notifier resolves (in app, plus
 * Telegram for an adult who asked for it). Never throws out. */
export async function runReadonlyBrief({ person, trigger }: { person: BriefPerson; trigger: BriefTrigger }, deps: BriefDeps): Promise<BriefResult> {
  // The two checks come first and touch nothing: no conversation, no taint, no turn, no notice.
  if (!briefPersonAllowed(person)) return { status: "skipped", reason: "not_adult" };
  if (!deps.engineIsStack()) return { status: "skipped", reason: "engine_not_stack" };
  // The trigger says why this brief ran (a schedule tick or one new mail); the note itself is the same either way,
  // so nothing below branches on it yet.
  void trigger;
  try {
    const conversationId = await deps.createConversation(person.id);
    // Both bits before the first turn: whatever the brief reads from an account is other-people content in a
    // conversation nobody else is reading.
    deps.markTaint(conversationId, { untrusted: true, private: true });
    const run = {};
    markReadonlyBrief(run);
    // An unattended run may never park an ask and names only the brief tools.
    const turn = await deps.runTurn({ conversationId, person, gate: briefVerbAllowed, run, askAllowed: false, tools: [...BRIEF_TOOLS] });
    // The answer is schema JSON or it is a failure: a chatty note is never forwarded raw.
    const parsed = parseBriefOutput(turn.text);
    if (!parsed.ok) throw new Error("brief answer off schema");
    const auditRows = deps.auditRows ? await deps.auditRows(conversationId) : [];
    const safeRead = async <T>(read: (() => T | Promise<T>) | undefined, fallback: T): Promise<{ value: T; failed: boolean }> => {
      if (!read) return { value: fallback, failed: false };
      try { return { value: await read(), failed: false }; } catch { return { value: fallback, failed: true }; }
    };
    const errands = await safeRead(deps.waitingErrands ? () => deps.waitingErrands!(person.id) : undefined, [] as Array<{ text: string }>);
    const calendar = await safeRead(deps.calendarClashes ? () => deps.calendarClashes!(person.id) : undefined, [] as Array<{ text: string }>);
    const calendarData = calendar.failed ? [...calendar.value, { text: "Calendar could not be read." }] : calendar.value;
    const { sent } = await deliverBrief(parsed.value, auditRows, person.id, deps.notify, deps.openLoops ? await deps.openLoops(person.id) : [], errands.value, calendarData);
    return { status: "ran", conversationId, channels: ["in_app"], notified: sent };
  } catch {
    // A brief that did not finish says so once, through the same declared channel, and keeps the failure to itself.
    try {
      await deps.notify("brief.failed", { text: "I could not finish your note this time. It will try again at the next run." }, person.id);
    } catch {
      // A notice that could not be sent changes nothing: the brief still failed, and nothing throws out.
    }
    return { status: "failed" };
  }
}
