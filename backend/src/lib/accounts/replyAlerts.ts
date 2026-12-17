// W3-B2 part A: reply alerts for one mail account. Headers only, counts only. The first run parks the cursor at the
// newest uid so turning the switch on never floods old mail; after that every message above the cursor is checked for
// being a reply to something this person sent, and however many replies arrive in one run produce exactly one alert.
// Nothing about the mail is stored beyond the uid cursor. Logs and results carry counts, never content.
import { isReplyToSent, parseReplyHeaders, type ReplyHeaders } from "./mailHeaders";
import { imapHeaderSource, readFromAddress } from "./mailTrigger";
import { checkTriggerAuth } from "./triggerAuth";
import { fetchImapSentIds, type ImapLike } from "./imap";
import type { Worth } from "./replyWorth";

export interface ReplyAlertDeps {
	/** Header-only peek of messages above the cursor, oldest first. Never downloads, never flags. */
	peekHeaders(sinceUid: number): Promise<{ uid: number; raw: string }[]>;
	/** Newest uid currently in the mailbox. */
	latestUid(): Promise<number>;
	/** Message ids this person sent, for the reply check. */
	sentIds(): Promise<ReadonlySet<string>>;
	/** The preset's authserv-id this account's provider stamps, if any. */
	authservId: string | undefined;
	/** Addresses (lower case) this person muted; a reply from one is not alerted. */
	mutedSenders?: ReadonlySet<string>;
	/** Root Message-IDs (lower case, brackets kept) this person muted. */
	mutedThreads?: ReadonlySet<string>;
	getCursor(): number | null;
	setCursor(uid: number): void;
	/** One "a reply came in" alert for the newest counted reply of the run, with no sender or subject in it. */
	notify(reply: { uid: number; raw: string; thread?: string }): Promise<void>;
	/** What one reply is worth to the home's own model. Optional: without it every counted reply alerts. */
	worth?(uid: number, raw: string): Promise<Worth>;
}

/** What one run did, as counts only: no address, subject, id or uid ever appears here. */
export type ReplyAlertCounts = { seen: number; replies: number; failedAuth: number };

/**
 * One reply check for one account: peek headers above the cursor, count the replies to something sent, and send a
 * single alert for the whole run. The cursor moves only after the alert succeeded, so a throwing notify leaves it
 * where it was and the next run looks at the same messages again.
 */
export async function checkReplies(deps: ReplyAlertDeps): Promise<ReplyAlertCounts> {
	const counts: ReplyAlertCounts = { seen: 0, replies: 0, failedAuth: 0 };

	const cursor = deps.getCursor();
	if (cursor === null) {
		// First run: park at the newest uid and say nothing, so old mail never floods the alert.
		deps.setCursor(await deps.latestUid());
		return counts;
	}

	const messages = await deps.peekHeaders(cursor);
	const sentIds = await deps.sentIds();

	let highest = cursor;
	// The newest counted reply, so the one alert of a run can be about the message that just landed.
	let newest: { uid: number; raw: string; thread?: string } | undefined;
	for (const msg of messages) {
		counts.seen += 1;
		if (msg.uid > highest) highest = msg.uid;
		try {
			const headers = await parseReplyHeaders(msg.raw);
			if (!isReplyToSent(headers, sentIds)) continue;
			const thread = replyThreadId(headers);
			if (thread !== undefined && deps.mutedThreads?.has(thread)) continue;
			const auth = checkTriggerAuth(msg.raw, { authservId: deps.authservId, fromAddress: readFromAddress(msg.raw) });
			if (!auth.ok) {
				counts.failedAuth += 1;
				continue;
			}
			const from = readFromAddress(msg.raw);
			if (from !== undefined && deps.mutedSenders?.has(from)) continue;
			// Past the muted and auth checks: the model reads the reply before it counts.
			let worthValue: Worth = "digest";
			if (deps.worth !== undefined) {
				try {
					worthValue = await deps.worth(msg.uid, msg.raw);
				} catch {
					worthValue = "digest"; // a failed read still counts, as the safe middle
				}
			}
			if (worthValue === "silent") continue;
			counts.replies += 1;
			newest = { uid: msg.uid, raw: msg.raw, thread };
		} catch {
			// a per-message failure changes nothing else; the loop goes on with the next message
		}
	}

	if (counts.replies > 0 && newest !== undefined) await deps.notify(newest);
	deps.setCursor(highest);
	return counts;
}

/** The root id for a reply thread, lower case with the parser's angle brackets retained. */
export function replyThreadId(headers: ReplyHeaders): string | undefined {
	const firstReference = headers.references?.match(/<[^<>]+>/)?.[0];
	const candidate = firstReference ?? headers.inReplyTo?.match(/<[^<>]+>/)?.[0] ?? headers.messageId;
	return candidate?.trim().toLowerCase() || undefined;
}

/** The addresses in the muted-senders text, lower case. */
export function mutedSenderSet(value: unknown): ReadonlySet<string> {
	return new Set(String(value ?? "").toLowerCase().split(/[\s,;]+/).filter((part) => part.includes("@")));
}

/** Thread ids in the muted-conversations text, lower case with angle brackets retained. */
export function mutedThreadSet(value: unknown): ReadonlySet<string> {
	return new Set(String(value ?? "").match(/<[^<>]+>/g)?.map((id) => id.toLowerCase()) ?? []);
}

/** The folder one account's replies are watched in. Kept in one place so every run reads the same folder. */
export const REPLY_ALERT_FOLDER = "INBOX";

/** The header-only peek for one account: the same lock, search and PEEK sweep the trigger poll uses. */
export function imapPeekSource(imap: ImapLike): ReplyAlertDeps["peekHeaders"] {
	const source = imapHeaderSource(imap);
	return async (sinceUid) => source.peekHeaders(REPLY_ALERT_FOLDER, sinceUid);
}

/** The sent-id lookup for one account. A failed lookup throws: an empty set would move the cursor past real replies and nobody would know. */
export function imapSentIdsSource(imap: ImapLike): ReplyAlertDeps["sentIds"] {
	return async () => fetchImapSentIds(imap);
}
