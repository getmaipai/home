// MAIL-ANALYZE-01 part B: mirrored public blocklists, checked offline; the refresh is gated and sends no person data.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { BLOCKLIST_CONSENT_LINE, BLOCKLIST_SOURCES, checkHostsOffline, ipInCidrs, loadBlocklists, parseHostList, parseSpamhausDrop, parseTranco, refreshBlocklists, unzipFirstEntry } from "./mailBlocklists";

/** A one-entry zip (deflate) built by hand, so the unzip helper is tested with a real container. */
function zipOneFile(name: string, text: string): Uint8Array {
  const data = deflateRawSync(Buffer.from(text));
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
  h.writeUInt32LE(data.length, 18); h.writeUInt32LE(Buffer.byteLength(text), 22); h.writeUInt16LE(Buffer.byteLength(name), 26);
  return new Uint8Array(Buffer.concat([h, Buffer.from(name), data]));
}

describe("blocklist parsing and offline checks", () => {
  test("parseHostList reads OpenPhish urls, Phishing.Database domains and URLhaus lines into lowercase hosts", () => {
    expect([...parseHostList("https://Evil.test/login\nhttp://bad.example.org:8080/x\n", "openphish")].sort()).toEqual(["bad.example.org", "evil.test"]);
    expect([...parseHostList("# c\nphish.example\nOther.Example\n", "phishingdb")].sort()).toEqual(["other.example", "phish.example"]);
    expect([...parseHostList('# id,dateadded,url\n"1","2026-01-01","http://mal.example/a.exe","online"\n', "urlhaus")]).toEqual(["mal.example"]);
  });

  test("unzipFirstEntry reads the first file of a zip and passes plain text through", () => {
    expect(unzipFirstEntry(zipOneFile("top-1m.csv", "1,google.com\n"))).toBe("1,google.com\n");
    expect(unzipFirstEntry(new TextEncoder().encode("plain"))).toBe("plain");
  });

  test("parseTranco keeps the top N domains, parseSpamhausDrop keeps the CIDRs, ipInCidrs matches", () => {
    expect([...parseTranco("1,google.com\n2,example.com\n3,third.org\n", 2)]).toEqual(["google.com", "example.com"]);
    const cidrs = parseSpamhausDrop("; header\n192.0.2.0/24 ; SBL1\n198.51.100.0/25 ; SBL2\n");
    expect(cidrs).toEqual(["192.0.2.0/24", "198.51.100.0/25"]);
    expect(ipInCidrs("192.0.2.77", cidrs)).toBe(true);
    expect(ipInCidrs("198.51.100.200", cidrs)).toBe(false);
  });

  test("checkHostsOffline matches a host or its registered domain against the phishing and malware sets", () => {
    const lists = { phishingHosts: new Set(["evil.test"]), malwareHosts: new Set(["mal.example"]), popularDomains: new Set(["google.com"]), droppedCidrs: [], pinnedAt: "2026-12-07T00:00:00Z", sources: {} };
    const out = checkHostsOffline(["login.evil.test", "google.com", "mal.example"], lists);
    expect(out.map((h) => `${h.host}:${h.list}`)).toEqual(["login.evil.test:phishing", "mal.example:malware"]);
  });
});

describe("blocklist refresh", () => {
  test("the sources are public https files, URLhaus is left out because its export now needs a key, and the consent line is plain", () => {
    expect(BLOCKLIST_SOURCES.map((s) => s.kind).sort()).toEqual(["openphish", "phishingdb", "spamhaus", "tranco"]);
    expect(BLOCKLIST_SOURCES.length).toBe(4);
    expect(BLOCKLIST_SOURCES.every((s) => s.url.startsWith("https://") && !s.url.includes("?"))).toBe(true);
    expect(BLOCKLIST_CONSENT_LINE).toContain("public");
    expect(BLOCKLIST_CONSENT_LINE).toContain("no mail");
  });

  test("with the setting off nothing is fetched", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bl-"));
    let calls = 0;
    const res = await refreshBlocklists({ dir, enabled: false, fetchBytes: async () => { calls++; return new Uint8Array(); } });
    expect(res.status).toBe("off");
    expect(calls).toBe(0);
  });

  test("with it on, each source is fetched by url only, written with a hash manifest, and loads back offline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bl-"));
    const urls: string[] = [];
    const bodies: Record<string, string> = {};
    for (const s of BLOCKLIST_SOURCES) {
      bodies[s.url] = s.kind === "openphish" ? "https://evil.test/a\n" : s.kind === "phishingdb" ? "phish.example\n" : s.kind === "tranco" ? "1,google.com\n" : "192.0.2.0/24 ; SBL1\n";
    }
    const res = await refreshBlocklists({ dir, enabled: true, now: new Date("2026-12-07T00:00:00Z"), fetchBytes: async (url) => { urls.push(url); const src = BLOCKLIST_SOURCES.find((x) => x.url === url)!; return src.kind === "tranco" ? zipOneFile("top.csv", bodies[url]!) : new TextEncoder().encode(bodies[url] ?? ""); } });
    expect(res.status).toBe("ok");
    expect(urls.sort()).toEqual(BLOCKLIST_SOURCES.map((s) => s.url).sort());
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { pinnedAt: string; sources: Record<string, { sha256: string; count: number }> };
    expect(manifest.pinnedAt).toBe("2026-12-07T00:00:00.000Z");
    expect(Object.values(manifest.sources).every((s) => /^[0-9a-f]{64}$/.test(s.sha256))).toBe(true);
    const lists = loadBlocklists(dir);
    expect(lists?.phishingHosts.has("evil.test")).toBe(true);
    expect(lists?.phishingHosts.has("phish.example")).toBe(true);
    expect(lists?.popularDomains.has("google.com")).toBe(true);
    expect(lists?.droppedCidrs).toEqual(["192.0.2.0/24"]);
  });

  test("a failed source keeps the old files and reports failed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bl-"));
    const res = await refreshBlocklists({ dir, enabled: true, fetchBytes: async () => { throw new Error("offline"); } });
    expect(res.status).toBe("failed");
    expect(loadBlocklists(dir)).toBeNull();
  });
});
