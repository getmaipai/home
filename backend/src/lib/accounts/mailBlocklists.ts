// MAIL-ANALYZE-01 part B: mirrored public blocklists.
// The refresh does plain GETs of fixed https files (no cookies, no query
// string, no body, no mail, link or person data in the request) and runs only
// when enabled. All checks against the lists happen offline on stored copies.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { getDomain } from "tldts";
import { makeDir } from "@/lib/classFolders";

/** One mirrored public list file. */
export const BLOCKLIST_SOURCES = [
	{ kind: "openphish", url: "https://openphish.com/feed.txt", file: "openphish.txt" },
	{ kind: "phishingdb", url: "https://raw.githubusercontent.com/mitchellkrogza/Phishing.Database/master/phishing-domains-ACTIVE.txt", file: "phishingdb.txt" },
	{ kind: "tranco", url: "https://tranco-list.eu/download_daily/top-1m.csv", file: "tranco-top-1m.csv.zip" },
	{ kind: "spamhaus", url: "https://www.spamhaus.org/drop/drop.txt", file: "spamhaus-drop.txt" },
] as const satisfies readonly { kind: "openphish" | "phishingdb" | "tranco" | "spamhaus"; url: string; file: string }[];

/** Plain sentence for the settings toggle; both "public" and "no mail" appear. */
export const BLOCKLIST_CONSENT_LINE =
	"Home downloads four public lists of known scam sites and hijacked networks once a week; it sends no mail, links or names, only asks for the files.";

/** Stored offline copy of the mirrored lists. */
export interface Blocklists {
	phishingHosts: Set<string>;
	malwareHosts: Set<string>;
	popularDomains: Set<string>;
	droppedCidrs: string[];
	pinnedAt: string;
	sources: Record<string, { sha256: string; count: number }>;
}

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Lowercase host from a url or bare domain line; strips scheme, port and path. */
function hostFrom(value: string): string | null {
	let v = value.trim().toLowerCase();
	if (v === "") return null;
	v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, ""); // scheme
	v = v.split("/")[0]!; // path
	if (v.includes("@")) v = v.slice(v.lastIndexOf("@") + 1); // userinfo
	if (v.startsWith("[")) {
		const end = v.indexOf("]"); // IPv6 literal, not useful as a host key
		if (end !== -1) return null;
	}
	const colon = v.lastIndexOf(":");
	if (colon !== -1 && /^\d*$/.test(v.slice(colon + 1))) v = v.slice(0, colon); // port
	return v === "" ? null : v;
}

/** Hosts from OpenPhish urls, Phishing.Database domains or URLhaus CSV lines. */
export function parseHostList(text: string, kind: "openphish" | "phishingdb" | "urlhaus"): Set<string> {
	const hosts = new Set<string>();
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		if (kind === "urlhaus") {
			// CSV; the url sits in the third quoted column.
			const cols = line.replace(/^"|"$/g, "").split('","');
			const url = cols[2];
			if (!url) continue;
			const host = hostFrom(url);
			if (host) hosts.add(host);
			continue;
		}
		const host = hostFrom(line);
		if (host) hosts.add(host);
	}
	return hosts;
}

/** Domains of the first topN "rank,domain" Tranco lines. */
export function parseTranco(csv: string, topN = 5000): Set<string> {
	const domains = new Set<string>();
	for (const raw of csv.split("\n")) {
		if (domains.size >= topN) break;
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		const comma = line.indexOf(",");
		if (comma === -1) continue;
		const domain = hostFrom(line.slice(comma + 1));
		if (domain) domains.add(domain);
	}
	return domains;
}

/** CIDRs from Spamhaus DROP text; the CIDR precedes " ;" and ";" lines are comments. */
export function parseSpamhausDrop(text: string): string[] {
	const cidrs: string[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line === "" || line.startsWith(";")) continue;
		const cidr = (line.split(" ;")[0] ?? "").trim();
		if (/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(cidr)) cidrs.push(cidr);
	}
	return cidrs;
}

/** IPv4 membership test against CIDRs, done with bit math; other families never match. */
export function ipInCidrs(ip: string, cidrs: string[]): boolean {
	const parts = ip.trim().split(".");
	if (parts.length !== 4) return false;
	let value = 0;
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return false;
		value = value * 256 + Number(part);
	}
	for (const cidr of cidrs) {
		const [network, prefixText] = cidr.split("/");
		const prefix = prefixText === undefined ? 32 : Number(prefixText);
		if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) continue;
		const netParts = (network ?? "").split(".");
		if (netParts.length !== 4) continue;
		let net = 0;
		let bad = false;
		for (const part of netParts) {
			if (!/^\d{1,3}$/.test(part) || Number(part) > 255) {
				bad = true;
				break;
			}
			net = net * 256 + Number(part);
		}
		if (bad) continue;
		const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
		if ((value >>> 0 & mask) === (net >>> 0 & mask)) return true;
	}
	return false;
}

/** First entry of a zip as text (stored or deflate), or the whole bytes as UTF-8. Capped at 64 MB. */
export function unzipFirstEntry(bytes: Uint8Array): string {
	const decode = (out: Uint8Array): string => {
		if (out.byteLength > MAX_OUTPUT_BYTES) throw new Error("blocklist file is larger than 64 MB");
		return new TextDecoder().decode(out);
	};
	if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const method = view.getUint16(8, true);
		const compressedSize = view.getUint32(18, true);
		const nameLength = view.getUint16(26, true);
		const extraLength = view.getUint16(28, true);
		const start = 30 + nameLength + extraLength;
		const end = Math.min(start + compressedSize, bytes.length);
		const data = bytes.subarray(start, end);
		if (method === 0) return decode(data);
		if (method === 8) return decode(new Uint8Array(inflateRawSync(data)));
		throw new Error("blocklist zip uses an unsupported compression method");
	}
	return decode(bytes);
}

/** Offline scan: hosts matching the phishing or malware sets, in input order. Popular domains never report. */
export function checkHostsOffline(hosts: string[], lists: Pick<Blocklists, "phishingHosts" | "malwareHosts" | "popularDomains">): { host: string; list: "phishing" | "malware" }[] {
	const hits: { host: string; list: "phishing" | "malware" }[] = [];
	for (const raw of hosts) {
		const host = raw.trim().toLowerCase();
		if (host === "") continue;
		const registered = getDomain(host) || host;
		if (lists.popularDomains.has(host) || lists.popularDomains.has(registered)) continue;
		if (lists.phishingHosts.has(host) || lists.phishingHosts.has(registered)) {
			hits.push({ host: raw, list: "phishing" });
		} else if (lists.malwareHosts.has(host) || lists.malwareHosts.has(registered)) {
			hits.push({ host: raw, list: "malware" });
		}
	}
	return hits;
}

function sha256Hex(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

interface Manifest {
	pinnedAt: string;
	sources: Record<string, { sha256: string; count: number }>;
}

/** Number of parsed entries stored for one source. */
function countFor(parsed: Set<string> | string[]): number {
	return parsed instanceof Set ? parsed.size : parsed.length;
}

function parseSource(kind: string, text: string): { hosts?: Set<string>; domains?: Set<string>; cidrs?: string[] } {
	if (kind === "openphish" || kind === "phishingdb" || kind === "urlhaus") return { hosts: parseHostList(text, kind as "openphish") };
	if (kind === "tranco") return { domains: parseTranco(text) };
	if (kind === "spamhaus") return { cidrs: parseSpamhausDrop(text) };
	return {};
}

/** Read dir/manifest.json plus the stored per-source files; null when the manifest is missing or unreadable. */
export function loadBlocklists(dir: string): Blocklists | null {
	let manifest: Manifest;
	try {
		manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
	} catch {
		return null;
	}
	if (typeof manifest !== "object" || manifest === null || typeof manifest.pinnedAt !== "string" || typeof manifest.sources !== "object" || manifest.sources === null) {
		return null;
	}
	const lists: Blocklists = {
		phishingHosts: new Set(),
		malwareHosts: new Set(),
		popularDomains: new Set(),
		droppedCidrs: [],
		pinnedAt: manifest.pinnedAt,
		sources: manifest.sources,
	};
	for (const source of BLOCKLIST_SOURCES) {
		let text: string;
		try {
			text = readFileSync(join(dir, source.file), "utf8");
		} catch {
			continue; // a missing file leaves that source empty
		}
		const parsed = parseSource(source.kind, text);
		if (parsed.hosts) for (const h of parsed.hosts) lists.phishingHosts.add(h);
		if (parsed.domains) for (const d of parsed.domains) lists.popularDomains.add(d);
		if (parsed.cidrs) lists.droppedCidrs.push(...parsed.cidrs);
	}
	return lists;
}

/** Plain GET of a fixed https file: generic user agent only, 30 s timeout, 100 MB cap. */
async function defaultFetchBytes(url: string): Promise<Uint8Array> {
	const res = await fetch(url, {
		headers: { "user-agent": "MaiPai-Home" },
		signal: AbortSignal.timeout(30_000),
	});
	if (!res.ok) throw new Error("download failed");
	const buffer = new Uint8Array(await res.arrayBuffer());
	if (buffer.byteLength > 100 * 1024 * 1024) throw new Error("download too large");
	return buffer;
}

export interface RefreshResult {
	status: "off" | "ok" | "failed";
	reason?: string;
	pinnedAt?: string;
}

/** Fetch every mirrored list, then write files and manifest atomically only when all succeeded. */
export async function refreshBlocklists(options: {
	dir: string;
	enabled: boolean;
	fetchBytes?: (url: string) => Promise<Uint8Array>;
	now?: Date;
}): Promise<RefreshResult> {
	if (!options.enabled) return { status: "off" };
	const fetchBytes = options.fetchBytes ?? defaultFetchBytes;
	const texts = new Map<string, string>();
	for (const source of BLOCKLIST_SOURCES) {
		let bytes: Uint8Array;
		try {
			bytes = await fetchBytes(source.url);
		} catch {
			// Short plain reason only; never echo urls or server text.
			return { status: "failed", reason: `could not download the ${source.kind} list` };
		}
		try {
			texts.set(source.kind, unzipFirstEntry(bytes));
		} catch {
			return { status: "failed", reason: `could not read the ${source.kind} list` };
		}
	}
	const pinnedAt = (options.now ?? new Date()).toISOString();
	const sources: Record<string, { sha256: string; count: number }> = {};
	makeDir(options.dir, { recursive: true });
	const staged: { path: string; data: string }[] = [];
	for (const source of BLOCKLIST_SOURCES) {
		const text = texts.get(source.kind)!;
		const parsed = parseSource(source.kind, text);
		const count = countFor(parsed.hosts ?? parsed.domains ?? parsed.cidrs ?? new Set<string>());
		sources[source.kind] = { sha256: sha256Hex(text), count };
		staged.push({ path: join(options.dir, source.file), data: text });
	}
	staged.push({ path: join(options.dir, "manifest.json"), data: JSON.stringify({ pinnedAt, sources } satisfies Manifest) });
	// Atomic swap: write temp names first, then rename, so old files survive partial runs.
	const renames: { from: string; to: string }[] = [];
	for (const item of staged) {
		const temp = join(options.dir, `.tmp-${randomUUID()}`);
		writeFileSync(temp, item.data);
		renames.push({ from: temp, to: item.path });
	}
	for (const r of renames) renameSync(r.from, r.to);
	return { status: "ok", pinnedAt };
}
