// MAIL-ANALYZE-01 part C: the mailbox sweep. Headers and short snippets for
// everyone, bodies only for a flagged sample, resumable capped batches. The
// classifier is pure and synchronous; weak model signals arrive as plain text
// in and plain { label, score } out and never set a category on their own.
import { checkHostsOffline, type Blocklists } from "./mailBlocklists";
import { linkHosts, linkMismatch, lookalikeOf, parseAuthResults, registeredDomain } from "./mailSignals";
import type { RunTaint } from "./taint";

/** One header-level record plus a short snippet; the sweep never sees more than this per message. */
export interface HeaderRecord {
	id: string;
	from: string;
	address?: string;
	subject: string;
	date: string;
	headers: {
		listId?: string;
		listUnsubscribe?: string;
		listUnsubscribePost?: string;
		precedence?: string;
		authResults?: string;
		autoSubmitted?: string;
		replyTo?: string;
		to?: string;
	};
	snippet: string; // at most 300 characters
}

/** What the classifier may consult besides the message itself. Addresses are compared lowercase. */
export interface SweepContext {
	contactAddresses: Set<string>;
	repliedTo: Set<string>;
	knownDomains: string[];
	blocklists: Blocklists | null;
}

/** Where the sweep reads: one capped page of headers per call, bodies on demand. */
export interface HeaderSource {
	page(cursor: string | null, limit: number): Promise<{ records: HeaderRecord[]; next: string | null }>;
	readBody(id: string): Promise<string>;
}

/** Weak model signal. It receives text only, never a tool, an id or an account. */
export type WeakSignal = (input: { text: string }) => Promise<{ label: string; score: number }>;

export type Category = "scam" | "promo" | "receipt" | "travel" | "bill" | "social" | "personal" | "vip" | "other";

/** Result for one record. `weak` holds weak model outputs; they never set a category alone. */
export interface Classified {
	id: string;
	category: Category;
	flagged: boolean;
	unsubscribable: boolean;
	reasons: string[];
	weak: { label: string; score: number }[];
}

const SNIPPET_MAX = 300;
const BODY_TEXT_MAX = 2000;

/** Cut a snippet to the stored maximum. */
function clipSnippet(text: string): string {
	return text.slice(0, SNIPPET_MAX);
}

/** Lowercase bare sender domain, or null when there is no usable address. */
function senderDomain(address: string | undefined): string | null {
	if (!address) return null;
	const at = address.lastIndexOf("@");
	if (at <= 0 || at === address.length - 1) return null;
	return address.slice(at + 1).toLowerCase();
}

/** Scam reasons from structured fields only: lookalikes, auth failures, blocklisted links. */
function scamReasons(rec: HeaderRecord, ctx: SweepContext): { reasons: string[]; blocklistHits: number } {
	const reasons: string[] = [];
	let blocklistHits = 0;
	const domain = senderDomain(rec.address);
	if (domain) {
		const known = lookalikeOf(domain, ctx.knownDomains);
		if (known) reasons.push(`lookalike of ${known}`);
	}
	const auth = parseAuthResults(rec.headers.authResults);
	if (auth.spf === "fail" || auth.dkim === "fail" || auth.dmarc === "fail") {
		reasons.push("failed sender checks");
	}
	const hosts = linkHosts(clipSnippet(rec.snippet));
	if (ctx.blocklists && hosts.length > 0) {
		for (const hit of checkHostsOffline(hosts, ctx.blocklists)) {
			reasons.push(`link on a ${hit.list} list: ${hit.host}`);
			blocklistHits += 1;
		}
	}
	// Mismatch alone is noise; only report it when another signal already fired.
	if (domain && hosts.length > 0 && reasons.length > 0) {
		for (const host of linkMismatch(domain, hosts)) {
			reasons.push(`link host differs from sender: ${host}`);
		}
	}
	return { reasons, blocklistHits };
}

/** Fixed subject keyword rules, checked in receipt, travel, bill order. */
function subjectCategory(subject: string): Category | null {
	const s = subject.toLowerCase();
	if (["receipt", "order", "invoice paid"].some((w) => s.includes(w))) return "receipt";
	if (["flight", "itinerary", "hotel", "reservation", "boarding"].some((w) => s.includes(w))) return "travel";
	if (["statement", "amount due", "bill", "payment due"].some((w) => s.includes(w))) return "bill";
	return null;
}

const SOCIAL_DOMAINS = new Set(["facebook.com", "linkedin.com", "instagram.com", "twitter.com", "x.com", "reddit.com"]);

/** True for noreply-style senders at known social networks. */
function isSocialSender(address: string | undefined): boolean {
	if (!address) return false;
	const at = address.lastIndexOf("@");
	if (at <= 0) return false;
	const local = address.slice(0, at).toLowerCase();
	if (!local.includes("noreply") && !local.includes("no-reply")) return false;
	const reg = registeredDomain(address.slice(at + 1).toLowerCase());
	return reg !== null && SOCIAL_DOMAINS.has(reg);
}

/** Classify one record from structured fields and fixed rules only. Pure and synchronous. */
export function classifyRecord(rec: HeaderRecord, ctx: SweepContext): Classified {
	const { reasons, blocklistHits } = scamReasons(rec, ctx);
	const address = rec.address?.toLowerCase();
	const inContacts = address !== undefined && ctx.contactAddresses.has(address);
	const replied = address !== undefined && ctx.repliedTo.has(address);
	const bulk = rec.headers.precedence !== undefined && ["bulk", "list"].includes(rec.headers.precedence.toLowerCase());
	const isScam = reasons.length >= 2 || blocklistHits > 0;
	let category: Category = "other";
	if (isScam) category = "scam";
	else if (inContacts && replied) category = "vip";
	else if (rec.headers.listUnsubscribe || rec.headers.listId || bulk) category = "promo";
	else {
		const bySubject = subjectCategory(rec.subject);
		if (bySubject) category = bySubject;
		else if (isSocialSender(rec.address)) category = "social";
		else if (inContacts) category = "personal";
	}
	return {
		id: rec.id,
		category,
		flagged: category === "scam" || reasons.length === 1,
		unsubscribable: category !== "scam" && Boolean(rec.headers.listUnsubscribe),
		reasons,
		weak: [],
	};
}

/** True when a weak output is confident enough to back a single code signal. */
function agrees(o: { label: string; score: number }): boolean {
	const label = o.label.toLowerCase();
	return o.score >= 0.8 && (label.includes("phish") || label.includes("spam"));
}

/** Read one capped page, classify every record, then read bodies only for flagged records up to maxBodies. */
export async function runSweep(options: {
	source: HeaderSource;
	ctx: SweepContext;
	maxPerRun: number;
	maxBodies: number;
	cursor: string | null;
	weakSignals?: WeakSignal[];
}): Promise<{ results: Classified[]; cursor: string | null; done: boolean; bodiesRead: number; taint: RunTaint }> {
	const { source, ctx, maxPerRun, maxBodies, cursor } = options;
	const page = await source.page(cursor, maxPerRun);
	const results = page.records.map((rec) => classifyRecord(rec, ctx));
	const texts = new Map<string, string>();
	for (const rec of page.records) texts.set(rec.id, clipSnippet(rec.snippet));
	let bodiesRead = 0;
	for (const classified of results) {
		if (bodiesRead >= maxBodies) break;
		if (!classified.flagged) continue;
		const body = await source.readBody(classified.id);
		bodiesRead += 1;
		texts.set(classified.id, body.slice(0, BODY_TEXT_MAX));
	}
	for (let i = 0; i < results.length; i++) {
		const classified = results[i]!;
		const text = texts.get(classified.id) ?? "";
		for (const signal of options.weakSignals ?? []) {
			try {
				classified.weak.push(await signal({ text }));
			} catch {
				// A failing model says nothing; ignore it.
			}
		}
		if (classified.category !== "scam" && classified.reasons.length === 1 && classified.weak.some(agrees)) {
			classified.category = "scam";
			classified.reasons.push("model agrees");
		}
	}
	return {
		results,
		cursor: page.next,
		done: page.next === null,
		bodiesRead,
		taint: { untrusted: true, private: true },
	};
}
