// MAIL-TRIGGER-01: a person-defined filter (exact sender addresses) polled every 15 minutes with headers only.
// Mail that fails the auth check is never downloaded and never marked read; a match starts the read-only brief for
// that message uid and nothing about the mail is stored, only the uid cursor. Logs carry counts, never content.
// SCHED-02/ROUTINES-01 is not built, so runScheduledMailTriggers below is the seam the scheduler will call every
// TRIGGER_POLL_MS; there is no second scheduler here and nothing stores mail.
import { HEADER_FIELDS, isReplyToSent, parseReplyHeaders } from "./mailHeaders";
import { briefPersonAllowed, type BriefPerson } from "./briefReadonly";
import { checkTriggerAuth, senderMatches } from "./triggerAuth";
import type { ImapLike } from "./imap";

/** How often a trigger polls: every 15 minutes. */
export const TRIGGER_POLL_MS = 15 * 60_000;

/** No more than this many briefs started by one filter in the trailing hour. */
export const TRIGGER_RUNS_PER_HOUR = 4;

/** True when nothing has been polled yet or at least TRIGGER_POLL_MS have passed. */
export function isPollDue(lastPoll: Date | null, now: Date): boolean {
  if (lastPoll === null) return true;
  return now.getTime() - lastPoll.getTime() >= TRIGGER_POLL_MS;
}

/** One person's trigger: the exact senders they typed, and whether it is on. */
export type TriggerFilter = {
  id: string;
  person: BriefPerson;
  senders: string[];
  enabled: boolean;
};

/** What poll happened, as counts only: no address, subject, id or uid ever appears here. */
export type TriggerCounts = {
  seen: number;
  matched: number;
  failedAuth: number;
  capped: number;
  started: number;
};

/** Everything a poll touches, injected: no db, no network, no imap here. */
export type TriggerDeps = {
  /** The preset's authserv-id this filter's provider stamps, if any. */
  authservId(filter: TriggerFilter): string | undefined;
  /** Header-only peek of messages above the cursor, oldest first. Never downloads, never flags. */
  peekHeaders(filter: TriggerFilter, sinceUid: number): Promise<{ uid: number; raw: string }[]>;
  /** Start the read-only brief for one message reference (the uid as a string). */
  startBrief(person: BriefPerson, messageRef: string): Promise<{ status: string }>;
  getCursor(filter: TriggerFilter): number;
  setCursor(filter: TriggerFilter, uid: number): void;
  /** Runs started by this filter in the trailing hour. */
  recentRuns(filter: TriggerFilter, now: Date): number;
  /** Message ids this person sent, for the reply check. Optional: without it only the sender filter runs. */
  sentIds?(): Promise<ReadonlySet<string>>;
  recordRun(filter: TriggerFilter, now: Date): void;
  /** Counts only; the entry never holds mail content. */
  log(entry: TriggerCounts): void;
  now(): Date;
};

const ZERO: TriggerCounts = { seen: 0, matched: 0, failedAuth: 0, capped: 0, started: 0 };

/** Unfold a raw header block (continuations start with space or tab) into logical header lines. */
function unfold(raw: string): string[] {
  const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (line === "") break; // end of the header block
    if (/^[ \t]/.test(line)) {
      if (out.length > 0) out[out.length - 1] += ` ${line.trim()}`;
    } else {
      out.push(line);
    }
  }
  return out;
}

/** The From address of a raw header block: first From header, angle address or bare address, lowercased. */
export function readFromAddress(raw: string): string | undefined {
  let value: string | undefined;
  for (const line of unfold(raw)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    if (line.slice(0, colon).trim().toLowerCase() === "from") {
      value = line.slice(colon + 1).trim();
      break; // only the first From header
    }
  }
  if (value === undefined || value === "") return undefined;
  const angled = /<([^>]*)>/.exec(value);
  const addr = (angled ? angled[1]! : value).trim().toLowerCase();
  // unreadable: empty, or holding no address at all
  if (addr === "" || !addr.includes("@")) return undefined;
  return addr;
}

/** One poll of one filter: peek headers above the cursor, count what happened, move the cursor past everything seen. */
export async function pollMailTrigger(filter: TriggerFilter, deps: TriggerDeps): Promise<TriggerCounts> {
  // A disabled filter, a person who may not have a brief or an empty sender list touches no dep at all.
  if (!filter.enabled) return { ...ZERO };
  if (!briefPersonAllowed(filter.person)) return { ...ZERO };
  if (filter.senders.length === 0) return { ...ZERO };

  const now = deps.now();
  const counts: TriggerCounts = { ...ZERO };
  const sinceUid = deps.getCursor(filter);
  const messages = await deps.peekHeaders(filter, sinceUid);
  const sentIds = deps.sentIds !== undefined ? await deps.sentIds() : null;

  let highest = sinceUid;
  for (const msg of messages) {
    counts.seen += 1;
    if (msg.uid > highest) highest = msg.uid;
    try {
      const fromAddress = readFromAddress(msg.raw);
      // A message counts when its sender is on the list or it replies to something sent; only those are auth checked.
      const senderHit = fromAddress !== undefined && senderMatches(filter.senders, fromAddress);
      const replyHit = sentIds !== null && isReplyToSent(await parseReplyHeaders(msg.raw), sentIds);
      if (fromAddress === undefined || (!senderHit && !replyHit)) continue;
      const auth = checkTriggerAuth(msg.raw, { authservId: deps.authservId(filter), fromAddress });
      if (!auth.ok) {
        counts.failedAuth += 1;
        continue;
      }
      counts.matched += 1;
      if (deps.recentRuns(filter, now) >= TRIGGER_RUNS_PER_HOUR) {
        counts.capped += 1;
        continue;
      }
      deps.recordRun(filter, now);
      await deps.startBrief(filter.person, String(msg.uid));
      counts.started += 1;
    } catch {
      // a per-message failure changes nothing else; the loop goes on with the next message
    }
  }

  if (counts.seen > 0) deps.setCursor(filter, highest);
  deps.log(counts);
  return counts;
}

/** The header-only IMAP source: lock, search above the cursor, one PEEK fetch, release. Nothing is downloaded. */
export function imapHeaderSource(imap: ImapLike): {
  peekHeaders(folder: string, sinceUid: number): Promise<{ uid: number; raw: string }[]>;
} {
  return {
    async peekHeaders(folder, sinceUid) {
      const lock = (await imap.getMailboxLock(folder)) as { release?: () => unknown } | undefined;
      try {
        // "n:*" always answers with the last message even when it is older, so drop anything at or below the cursor.
        const uids = (await imap.search(folder, { uid: `${sinceUid + 1}:*` }, { all: true })).filter((uid) => uid > sinceUid);
        if (uids.length === 0) return [];
        const req = [`BODY.PEEK[HEADER.FIELDS (${HEADER_FIELDS.join(" ")})]`];
        const fetched = await imap.fetch(folder, uids, req, { uid: true });
        const out: { uid: number; raw: string }[] = [];
        for (const uid of uids) {
          const headers = fetched.get(uid)?.headers;
          if (headers === undefined) continue;
          out.push({ uid, raw: typeof headers === "string" ? headers : headers.toString("utf8") });
        }
        return out;
      } finally {
        try {
          await lock?.release?.();
        } catch {
          // a lock the server already dropped needs no release
        }
      }
    },
  };
}

/** Whether the scheduled trigger poll runs at all. Off until SCHED-02/ROUTINES-01 exists to call it. */
export const MAIL_TRIGGER_ENABLED = false as boolean;

/** The scheduler seam: while off it touches nothing; when on it polls every filter and returns the counts. */
export async function runScheduledMailTriggers(
  filters: TriggerFilter[],
  deps: TriggerDeps,
): Promise<{ status: "disabled" } | { status: "ran"; counts: TriggerCounts[] }> {
  if (!MAIL_TRIGGER_ENABLED) return { status: "disabled" };
  const counts: TriggerCounts[] = [];
  for (const filter of filters) counts.push(await pollMailTrigger(filter, deps));
  return { status: "ran", counts };
}
