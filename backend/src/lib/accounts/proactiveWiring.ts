// W3-B2 part B1: the reply alerts wiring. Turns the mail.reply_alerts switch into scheduled checks: every adult with the
// switch on gets one check per active mail account that grants a read verb. Each run peeks headers above the account's
// remembered uid cursor (reply_alert_cursors), counts the replies to something this person sent, and fires at most one
// "mail.reply_arrived" alert for the whole run. The first run parks the cursor at the newest uid, so turning the switch
// on never floods old mail.
import { eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people, replyAlertCursors } from "@/db/schema";
import { trigger, nextMorning } from "@/lib/notifications";
import { getPersonSettingValue } from "@/lib/settings";
import { modelAllowsBackgroundTurns } from "@/lib/schedules/backgroundTurns";
import { audienceBand, isGuestRole } from "@/lib/audience";
import type { PersonRow } from "@/types";
import { briefPersonAllowed } from "./briefReadonly";
import type { ReplyCheckClient } from "./sessions";
import { checkReplies, imapPeekSource, imapSentIdsSource, mutedSenderSet, mutedThreadSet } from "./replyAlerts";
import { replyExcerpt, replyWorth } from "./replyWorth";
import { readFromAddress } from "./mailTrigger";
import { summarizeReply, type ReplySummaryDeps } from "./replySummary";
import type { ProactiveCheck } from "./proactiveScheduler";
import { listAccounts } from "./store";

/** Fifteen minutes: how often Home looks at the headers of new mail while the switch is on. */
const EVERY_MS = 15 * 60_000;

/** The Subject header value of a raw header block, unfolded and trimmed. Absent gives an empty string. */
function readSubjectHeader(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let value: string | undefined;
  for (const line of lines) {
    if (line === "") break; // end of the header block
    if (/^[ \t]/.test(line)) {
      if (value !== undefined) value += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    if (line.slice(0, colon).trim().toLowerCase() === "subject") { value = line.slice(colon + 1).trim(); break; }
  }
  return value ?? "";
}

/** Who may have reply alerts at all (C3): adults by default, a child or teen only where an admin has allowed it, never a guest. */
export function replyAlertsAllowed(person: PersonRow): boolean {
  return !isGuestRole(person.role) && getPersonSettingValue(person, "access.reply_alerts") === true;
}

/** One check per active mail account of every switched-on person who is allowed. `openClient` returns null when the account has no
 * usable credentials right now; the check then stays quiet until the next tick instead of failing. */
export async function replyAlertChecks(deps: {
  openClient(person: PersonRow, account: ReturnType<typeof listAccounts>[number]): Promise<ReplyCheckClient | null>;
  /** Whether the household model is marked for unattended turns. Injected so a test can flip it; the real check reads the model record. */
  allowsBackground?(): boolean | Promise<boolean>;
  /** The summary's own deps, handed straight to summarizeReply() (its turn runner among them). */
  summary?: ReplySummaryDeps;
}): Promise<ProactiveCheck[]> {
  const rows = db.select().from(people).where(isNull(people.deletedAt)).all() as PersonRow[];
  const checks: ProactiveCheck[] = [];
  for (const person of rows) {
    if (!replyAlertsAllowed(person)) continue;
    if (getPersonSettingValue(person, "mail.reply_alerts") !== true) continue;
    for (const account of listAccounts(person.id)) {
      if (account.status !== "active") continue;
      if (!account.verbs.includes("mail_read")) continue; // a calendar or contacts grant is not leave to read mail
      checks.push({
        id: account.id,
        personId: person.id,
        mailboxLabel: account.account,
        everyMs: EVERY_MS,
        async run(): Promise<void> {
          const opened = await deps.openClient(person, account);
          if (opened === null) return;
          const { client, authservId } = opened;
          try {
            await checkReplies({
              peekHeaders: imapPeekSource(client),
              sentIds: imapSentIdsSource(client),
              authservId,
              mutedSenders: mutedSenderSet(getPersonSettingValue(person, "mail.muted_senders")),
              mutedThreads: mutedThreadSet(getPersonSettingValue(person, "mail.muted_threads")),
              latestUid: async () => {
                const uids = await client.search("INBOX", {}, { all: true });
                return uids.length === 0 ? 0 : Math.max(...uids);
              },
              getCursor: () => db.select().from(replyAlertCursors).where(eq(replyAlertCursors.accountId, account.id)).get()?.lastUid ?? null,
              setCursor: (uid) => {
                db.insert(replyAlertCursors).values({ accountId: account.id, lastUid: uid })
                  .onConflictDoUpdate({ target: replyAlertCursors.accountId, set: { lastUid: uid } }).run();
              },
              notify: async (reply) => {
                // The alert keeps its fixed words either way; the only thing the summary adds is a turn to open.
                let summary: { turnId: string; text: string } | null = null;
                try {
                  // A summary is a model-written message, so it is only ever made for an adult (never a model-started message to a child or teen).
                  if (briefPersonAllowed({ role: person.role, band: audienceBand(person) }) && await (deps.allowsBackground ?? modelAllowsBackgroundTurns)()) {
                    summary = await summarizeReply(person, await replyExcerpt(client, reply.uid, readSubjectHeader(reply.raw)), deps.summary ?? {});
                  }
                } catch {
                  summary = null; // an unreadable reply or a failed turn costs nothing but the link
                }
                // The sender rides only on the person's own alert row, so "Mute this sender" has something to mute.
                const from = readFromAddress(reply.raw);
                await trigger("mail.reply_arrived", {
                  ...(from === undefined ? {} : { sender: from }),
                  ...(reply.thread === undefined ? {} : { thread: reply.thread }),
                }, {
                  personId: person.id,
                  ...(summary ? { subjectTurnId: summary.turnId, telegramText: summary.text } : {}),
                  ...(getPersonSettingValue(person, "mail.reply_delivery") === "morning" ? { holdUntil: nextMorning(person, new Date()).toISOString() } : {}),
                });
              },
              worth: async (uid, raw) => {
                try {
                  const subject = readSubjectHeader(raw);
                  return await replyWorth(await replyExcerpt(client, uid, subject));
                } catch {
                  return "digest"; // an unreadable reply still counts, as the safe middle
                }
              },
            });
          } finally {
            await client.logout();
          }
        },
      });
    }
  }
  return checks;
}
