// TRIGGER-AUTH-01: pure helpers for mail triggers. The sender list holds exact addresses a person typed;
// only the topmost Authentication-Results header counts, it must carry the preset's server id, and it must
// show DMARC pass or an aligned SPF or DKIM pass. No network, no mailbox.
import { registeredDomain } from "./mailSignals";
import { checkAddress } from "./mailSession";

export interface NormalizedSenders {
	ok: true;
	senders: string[];
}

export interface SenderError {
	ok: false;
	reason: "invalid" | "empty" | "too_many";
}

const MAX_SENDERS = 20;

/** Validate a typed sender list: exact addresses only, trimmed, lowercased, deduplicated in order. */
export function normalizeSenders(list: unknown): NormalizedSenders | SenderError {
	if (!Array.isArray(list)) return { ok: false, reason: "invalid" };
	if (list.length === 0) return { ok: false, reason: "empty" };
	if (list.length > MAX_SENDERS) return { ok: false, reason: "too_many" };
	const senders: string[] = [];
	for (const entry of list) {
		if (typeof entry !== "string") return { ok: false, reason: "invalid" };
		const candidate = entry.trim().toLowerCase();
		// Exact address only: no wildcard, no display name, no angle brackets, no inner spaces.
		if (candidate.includes("*") || candidate.includes("<") || candidate.includes(">") || /\s/.test(candidate)) {
			return { ok: false, reason: "invalid" };
		}
		try {
			const checked = checkAddress(candidate);
			if (!checked.includes("@") || !checked.split("@")[1]!.includes(".")) {
				return { ok: false, reason: "invalid" };
			}
			if (!senders.includes(checked)) senders.push(checked);
		} catch {
			return { ok: false, reason: "invalid" };
		}
	}
	return { ok: true, senders };
}

/** Exact, case-insensitive address match against the sender list. */
export function senderMatches(senders: string[], fromAddress: string | undefined): boolean {
	if (fromAddress === undefined) return false;
	const target = fromAddress.trim().toLowerCase();
	return senders.includes(target);
}

export type TriggerAuthOutcome = { ok: true } | { ok: false; reason: "no_header" | "server_id" | "no_pass" };

export interface TriggerAuthInput {
	authservId: string | undefined;
	fromAddress: string | undefined;
}

/** Unfold a raw header block (continuation lines start with space or tab) into logical header lines. */
function unfoldHeaders(raw: string): string[] {
	const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
	const headers: string[] = [];
	for (const line of lines) {
		if (line === "") break; // end of the header block
		if (/^[ \t]/.test(line)) {
			if (headers.length > 0) headers[headers.length - 1] += ` ${line.trim()}`;
		} else {
			headers.push(line);
		}
	}
	return headers;
}

interface ResultSegment {
	method: string;
	verdict: string;
	props: Map<string, string>;
}

/** Split the post-authserv-id part of a header into per-method segments with their own property lists. */
function parseSegments(body: string): ResultSegment[] {
	const segments: ResultSegment[] = [];
	for (const part of body.split(";")) {
		const tokens = part.trim().split(/\s+/).filter((t) => t !== "");
		if (tokens.length === 0) continue;
		const head = tokens[0]!;
		const eq = head.indexOf("=");
		if (eq <= 0) continue;
		const props = new Map<string, string>();
		for (const token of tokens.slice(1)) {
			const i = token.indexOf("=");
			if (i > 0) props.set(token.slice(0, i).toLowerCase(), token.slice(i + 1));
		}
		segments.push({ method: head.slice(0, eq).toLowerCase(), verdict: head.slice(eq + 1).toLowerCase(), props });
	}
	return segments;
}

function domainOf(address: string | undefined): string | null {
	if (!address) return null;
	const at = address.lastIndexOf("@");
	if (at < 0 || at === address.length - 1) return null;
	return registeredDomain(address.slice(at + 1));
}

/** Strip RFC 8601 CFWS comments (( ... )) so text inside parentheses never counts. Unbalanced parens are left alone. */
function stripComments(value: string): string {
	let out = value;
	while (true) {
		const next = out.replace(/\([^()]*\)/g, " ");
		if (next === out) break; // no innermost pair left (unbalanced or done)
		out = next;
	}
	return out;
}

/** Read the topmost Authentication-Results header and decide whether the message is trusted. */
export function checkTriggerAuth(rawHeaderBlock: string, input: TriggerAuthInput): TriggerAuthOutcome {
	const headers = unfoldHeaders(rawHeaderBlock);
	let headerValue: string | undefined;
	for (const header of headers) {
		const colon = header.indexOf(":");
		if (colon <= 0) continue;
		if (header.slice(0, colon).trim().toLowerCase() === "authentication-results") {
			headerValue = header.slice(colon + 1).trim();
			break; // only the topmost Authentication-Results counts
		}
	}
	if (headerValue === undefined) return { ok: false, reason: "no_header" };
	// Comments are metadata; remove them before parsing the authserv-id and the segments.
	headerValue = stripComments(headerValue);

	// The authserv-id is the first whitespace-separated token before the first ";"; a following version number is ignored.
	const semi = headerValue.indexOf(";");
	const authservIdToken = (semi >= 0 ? headerValue.slice(0, semi) : headerValue).trim().split(/\s+/)[0] ?? "";
	const rest = semi >= 0 ? headerValue.slice(semi + 1) : "";
	if (input.authservId === undefined || authservIdToken.toLowerCase() !== input.authservId.toLowerCase()) {
		return { ok: false, reason: "server_id" };
	}

	const segments = parseSegments(rest);
	// Check every dmarc segment: any fail makes the result no_pass even if another dmarc segment passed.
	const dmarcSegments = segments.filter((s) => s.method === "dmarc");
	if (dmarcSegments.some((s) => s.verdict === "fail")) return { ok: false, reason: "no_pass" };
	if (dmarcSegments.some((s) => s.verdict === "pass")) return { ok: true };

	const fromRd = domainOf(input.fromAddress);
	if (fromRd === null) return { ok: false, reason: "no_pass" };
	for (const segment of segments) {
		if (segment.verdict !== "pass") continue;
		if (segment.method === "spf") {
			const mailfrom = segment.props.get("smtp.mailfrom");
			if (!mailfrom) continue;
			// A value holding "@" is a full address: only the part after the last "@" is the host.
			const at = mailfrom.lastIndexOf("@");
			const host = at >= 0 ? mailfrom.slice(at + 1) : mailfrom;
			if (host !== "" && registeredDomain(host) === fromRd) return { ok: true };
		}
		if (segment.method === "dkim") {
			const headerD = segment.props.get("header.d");
			if (headerD && registeredDomain(headerD) === fromRd) return { ok: true };
		}
	}
	return { ok: false, reason: "no_pass" };
}
