// Pure, offline scam signals for mail analysis. No network, no model.
import { parse } from "tldts";
import { damerauLevenshtein } from "@/lib/fuzzyMatch";

/** Verdict for one authentication mechanism after reading Authentication-Results. */
export type AuthVerdict = "pass" | "fail" | "none";

export interface AuthResults {
	spf: AuthVerdict;
	dkim: AuthVerdict;
	dmarc: AuthVerdict;
}

/** Map a raw mechanism verdict token down to pass, fail or none. */
function collapseVerdict(raw: string): AuthVerdict {
	const v = raw.toLowerCase();
	if (v === "pass") return "pass";
	if (["fail", "softfail", "permerror", "temperror"].includes(v)) return "fail";
	return "none";
}

/** Read the first spf=, dkim= and dmarc= verdicts from an Authentication-Results header. */
export function parseAuthResults(header: string | undefined): AuthResults {
	const read = (mechanism: string): AuthVerdict => {
		if (!header) return "none";
		const match = header.match(new RegExp(`${mechanism}=([a-z0-9]+)`, "i"));
		return match ? collapseVerdict(match[1]!) : "none";
	};
	return { spf: read("spf"), dkim: read("dkim"), dmarc: read("dmarc") };
}

/** Registered domain (left of the public suffix plus the suffix), lowercase, or null. */
export function registeredDomain(host: string): string | null {
	const parsed = parse(host.toLowerCase());
	return parsed.domain ?? null;
}

/** Normalize homoglyph confusions: 0/o, 1/l/i, rn/m, vv/w. */
function normalizeHomoglyphs(name: string): string {
	let out = name;
	out = out.replaceAll("0", "o");
	out = out.replaceAll("1", "l");
	out = out.replaceAll("rn", "m");
	out = out.replaceAll("vv", "w");
	out = out.replaceAll("i", "l");
	return out;
}

/** Split a registered domain into its left name and public suffix, or null. */
function splitDomain(domain: string): { name: string; suffix: string } | null {
	const parsed = parse(domain);
	const suffix = parsed.publicSuffix;
	if (!suffix || !parsed.domain) return null;
	const name = domain.endsWith(`.${suffix}`) ? domain.slice(0, -(suffix.length + 1)) : "";
	if (!name) return null;
	return { name, suffix };
}

/** Return the known domain that this candidate impersonates, or null if it is not a lookalike. */
export function lookalikeOf(domain: string, known: readonly string[]): string | null {
	const candidate = domain.toLowerCase();
	if (known.some((k) => k.toLowerCase() === candidate)) return null;
	const parts = splitDomain(candidate);
	if (!parts) return null;
	const candidateName = normalizeHomoglyphs(parts.name);
	for (const k of known) {
		const knownParts = splitDomain(k.toLowerCase());
		if (!knownParts || knownParts.suffix !== parts.suffix) continue;
		const knownName = knownParts.name;
		if (normalizeHomoglyphs(knownName) === candidateName) return k;
		if (knownName.length >= 5 && damerauLevenshtein(candidateName, normalizeHomoglyphs(knownName)) <= 2) {
			return k;
		}
	}
	return null;
}

/** Lowercase unique http(s) link hosts found in text, in order of appearance, without ports. */
export function linkHosts(text: string): string[] {
	const hosts: string[] = [];
	const seen = new Set<string>();
	for (const match of text.matchAll(/https?:\/\/([^\s<>?"'()/#]+)/gi)) {
		const host = match[1]!.toLowerCase().replace(/:\d+$/, "");
		if (host && !seen.has(host)) {
			seen.add(host);
			hosts.push(host);
		}
	}
	return hosts;
}

/** Hosts whose registered domain differs from the sender's registered domain. */
export function linkMismatch(fromDomain: string, hosts: readonly string[]): string[] {
	const from = registeredDomain(fromDomain);
	return hosts.filter((host) => registeredDomain(host) !== from);
}
