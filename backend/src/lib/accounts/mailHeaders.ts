// MAIL-ANALYZE-01 part E: the mailparser header adapter that turns an imapflow
// header-only fetch into a HeaderRecord, plus the mailauth verification used
// only for the flagged sample. The bulk sweep trusts the provider's
// Authentication-Results header through parseAuthResults instead.
import { simpleParser } from "mailparser";
import { authenticate } from "mailauth";
import { checkAddress } from "./mailSession";
import type { AuthVerdict } from "./mailSignals";
import type { HeaderRecord } from "./mailAnalyzeSweep";

/** Fields for an imapflow `BODY.PEEK[HEADER.FIELDS (...)]` fetch: headers only, no body, no Received. */
export const HEADER_FIELDS: readonly string[] = [
	"From",
	"To",
	"Subject",
	"Date",
	"List-Id",
	"List-Unsubscribe",
	"List-Unsubscribe-Post",
	"Precedence",
	"Authentication-Results",
	"Auto-Submitted",
	"Reply-To",
	"Message-ID",
	"In-Reply-To",
	"References",
];

/** The threading and list headers a reply check needs, exactly as fetched (angle brackets kept). */
export type ReplyHeaders = {
	messageId?: string;
	inReplyTo?: string;
	references?: string;
	listId?: string;
	autoSubmitted?: string;
};

/**
 * Whether a message is a real reply to something this person sent: not a list mail, not an automated reply,
 * and its trimmed In-Reply-To is one of the sent message ids (exact string match, angle brackets kept).
 */
export function isReplyToSent(h: ReplyHeaders, sentMessageIds: ReadonlySet<string>): boolean {
	if (h.listId !== undefined && h.listId.trim() !== "") return false;
	if (h.autoSubmitted !== undefined && h.autoSubmitted.trim().toLowerCase() !== "no") return false;
	const irt = h.inReplyTo?.trim();
	if (irt === undefined || irt === "") return false;
	return sentMessageIds.has(irt);
}

/** Parse a fetched header block into ReplyHeaders. Missing headers stay absent; nothing throws. */
export async function parseReplyHeaders(raw: string): Promise<ReplyHeaders> {
	const parsed = await simpleParser(raw);
	const pick = (name: string) => rawHeader(parsed.headerLines, name);
	const out: ReplyHeaders = {};
	const messageId = pick("Message-ID");
	if (messageId !== undefined) out.messageId = messageId;
	const inReplyTo = pick("In-Reply-To");
	if (inReplyTo !== undefined) out.inReplyTo = inReplyTo;
	const references = pick("References");
	if (references !== undefined) out.references = references;
	const listId = pick("List-Id");
	if (listId !== undefined) out.listId = listId;
	const autoSubmitted = pick("Auto-Submitted");
	if (autoSubmitted !== undefined) out.autoSubmitted = autoSubmitted;
	return out;
}

/** Unfold a raw header line and return the value after the first colon, trimmed. Absent gives undefined. */
function rawHeader(headerLines: ReadonlyArray<{ key: string; line: string }>, name: string): string | undefined {
	const key = name.toLowerCase();
	for (const entry of headerLines) {
		if (entry.key === key) {
			const colon = entry.line.indexOf(":");
			if (colon === -1) return undefined;
			// Unfolding removes the line break and keeps the wrapping whitespace, so
			// angle brackets and lists survive exactly as written.
			return entry.line.slice(colon + 1).replace(/\r?\n/g, "").trim();
		}
	}
	return undefined;
}

/** Parse a fetched header block into a HeaderRecord. Never throws on a missing or odd From. */
export async function parseHeaderBlock(raw: string, id: string, snippet: string): Promise<HeaderRecord> {
	const parsed = await simpleParser(raw);
	const lines = parsed.headerLines;
	const pick = (name: string) => rawHeader(lines, name);

	let address: string | undefined;
	const firstAddr = parsed.from?.value?.[0]?.address;
	if (firstAddr) {
		try {
			address = checkAddress(firstAddr.toLowerCase());
		} catch {
			address = undefined;
		}
	}

	const headers: HeaderRecord["headers"] = {};
	const put = (name: keyof HeaderRecord["headers"], field: string) => {
		const value = pick(field);
		if (value !== undefined) headers[name] = value;
	};
	put("listId", "List-Id");
	put("listUnsubscribe", "List-Unsubscribe");
	put("listUnsubscribePost", "List-Unsubscribe-Post");
	put("precedence", "Precedence");
	put("authResults", "Authentication-Results");
	put("autoSubmitted", "Auto-Submitted");
	put("replyTo", "Reply-To");
	const toObjects = Array.isArray(parsed.to) ? parsed.to.flatMap((group) => group.value ?? []) : parsed.to?.value ?? [];
	const toAddresses = toObjects.flatMap((address) => address.address ? [address.address.toLowerCase()] : []);
	if (toAddresses.length) headers.to = toAddresses.join(", ");

	return {
		id,
		from: pick("From") ?? parsed.from?.text ?? "",
		address,
		subject: parsed.subject ?? "",
		date: parsed.date ? parsed.date.toISOString() : "",
		headers,
		snippet: snippet.slice(0, 300),
	};
}

/** Map one mailauth status keyword to a verdict. Anything unrecognized is "none". */
function verdict(status: string | undefined): AuthVerdict {
	if (status === "pass") return "pass";
	if (status === "fail" || status === "softfail" || status === "permerror" || status === "temperror") return "fail";
	return "none";
}

/** Combine per-signature DKIM statuses: any pass wins, otherwise any counted failure, else none. */
function dkimVerdict(results: Array<{ status?: { result?: string } }> | undefined): AuthVerdict {
	if (!results?.length) return "none";
	const statuses = results.map((r) => verdict(r.status?.result));
	if (statuses.includes("pass")) return "pass";
	if (statuses.includes("fail")) return "fail";
	return "none";
}

export interface VerifyAuthOptions {
	/** Injected DNS resolver (a local cache); nothing else may touch the network. */
	resolver: (name: string, rr?: string) => Promise<unknown>;
	ip?: string;
	helo?: string;
	mailFrom?: string;
}

/** Public key record names (`<selector>._domainkey.<domain>`) from the DKIM-Signature headers. */
function dkimKeyNames(raw: string): string[] {
	const names = new Set<string>();
	const blocks = raw.match(/^DKIM-Signature:[\s\S]*?(?=\r?\n(?!\t| )|\r?\n\r?\n)/gim) ?? [];
	for (const block of blocks) {
		let domain: string | undefined;
		let selector: string | undefined;
		for (const tag of block.split(";")) {
			const eq = tag.indexOf("=");
			if (eq === -1) continue;
			const key = tag.slice(0, eq).trim();
			const value = tag.slice(eq + 1).trim();
			if (key === "d") domain = value;
			if (key === "s") selector = value;
		}
		if (domain && selector) names.add(`${selector}._domainkey.${domain}`);
	}
	return [...names];
}

/**
 * Verify a raw message with mailauth for the flagged sample. Every DNS question
 * goes to the injected resolver. Any throw gives all three "none".
 */
export async function verifyAuth(
	raw: string,
	opts: VerifyAuthOptions,
): Promise<{ spf: AuthVerdict; dkim: AuthVerdict; dmarc: AuthVerdict }> {
	// mailauth skips the key lookup when the body hash already failed, so ask the
	// injected resolver for each published key record first. Errors are dropped;
	// authenticate reports the outcome.
	for (const name of dkimKeyNames(raw)) {
		try {
			await opts.resolver(name, "TXT");
		} catch {
			// the verifier reports the failure
		}
	}
	const authOpts: Record<string, unknown> = {
		resolver: opts.resolver,
		disableBimi: true,
		disableArc: true,
		trustReceived: false,
	};
	if (opts.ip !== undefined) authOpts.ip = opts.ip;
	if (opts.helo !== undefined) authOpts.helo = opts.helo;
	if (opts.mailFrom !== undefined) authOpts.sender = opts.mailFrom;
	try {
		const result = await authenticate(raw, authOpts);
		// Without a client IP (or an envelope to check against it) SPF never runs and
		// mailauth reports temperror; that is "never checked", so "none".
		const spfEvaluable = opts.ip !== undefined || opts.mailFrom !== undefined;
		return {
			spf: spfEvaluable && result.spf ? verdict(result.spf.status?.result) : "none",
			dkim: dkimVerdict(result.dkim?.results),
			dmarc: verdict(result.dmarc ? result.dmarc.status?.result : undefined),
		};
	} catch {
		return { spf: "none", dkim: "none", dmarc: "none" };
	}
}
