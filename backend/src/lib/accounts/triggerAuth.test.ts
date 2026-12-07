// TRIGGER-AUTH-01 (for MAIL-TRIGGER-01): the sender list is exact addresses a person typed; only the TOPMOST
// Authentication-Results header counts, it must carry the preset's server id, and it must show DMARC pass or an
// aligned SPF or DKIM pass. Pure functions: no network, no mailbox.
import { expect, test } from "bun:test";
import { checkTriggerAuth, normalizeSenders, senderMatches } from "./triggerAuth";

const ID = "mx.example.net";
const from = "news@news.example.com";
const block = (...lines: string[]) => `${lines.join("\r\n")}\r\nFrom: News <${from}>\r\n\r\n`;
const ar = (body: string, id = ID) => `Authentication-Results: ${id}; ${body}`;

test("normalizeSenders keeps exact addresses, lowercased, trimmed, deduplicated", () => {
  expect(normalizeSenders([" Alice@Example.com ", "alice@example.com", "bob@example.org"])).toEqual({ ok: true, senders: ["alice@example.com", "bob@example.org"] });
});

test("normalizeSenders refuses an empty list, wildcards, domains, display names and too many entries", () => {
  expect(normalizeSenders([])).toEqual({ ok: false, reason: "empty" });
  expect(normalizeSenders("a@b.com")).toEqual({ ok: false, reason: "invalid" });
  for (const bad of ["*@example.com", "*", "@example.com", "example.com", "a@*.com", "gmail.com", "Name <a@b.com>", "a@b", ""]) {
    expect(normalizeSenders([bad]).ok).toBe(false);
  }
  expect(normalizeSenders(Array.from({ length: 21 }, (_, i) => `u${i}@example.com`))).toEqual({ ok: false, reason: "too_many" });
});

test("senderMatches is an exact, case-insensitive address match", () => {
  expect(senderMatches(["news@news.example.com"], "News@News.Example.com")).toBe(true);
  expect(senderMatches(["news@news.example.com"], "evil-news@news.example.com")).toBe(false);
  expect(senderMatches(["news@news.example.com"], "news@news.example.com.evil.test")).toBe(false);
  expect(senderMatches(["news@news.example.com"], undefined)).toBe(false);
});

test("a topmost header from the preset's server with DMARC pass is accepted", () => {
  const raw = block(ar("dmarc=pass header.from=news.example.com; spf=pass smtp.mailfrom=news.example.com"));
  expect(checkTriggerAuth(raw, { authservId: ID, fromAddress: from })).toEqual({ ok: true });
});

test("the server id match is exact and case-insensitive; a missing preset id fails closed", () => {
  const raw = block(ar("dmarc=pass header.from=news.example.com", "MX.Example.NET"));
  expect(checkTriggerAuth(raw, { authservId: ID, fromAddress: from }).ok).toBe(true);
  expect(checkTriggerAuth(block(ar("dmarc=pass", "mx.example.net.evil.test")), { authservId: ID, fromAddress: from })).toEqual({ ok: false, reason: "server_id" });
  expect(checkTriggerAuth(raw, { authservId: undefined, fromAddress: from })).toEqual({ ok: false, reason: "server_id" });
});

test("only the topmost Authentication-Results counts: a forged pass below a real fail, or a forged top, both fail", () => {
  const realFailOnTop = block(ar("dmarc=fail header.from=news.example.com"), ar("dmarc=pass header.from=news.example.com"));
  expect(checkTriggerAuth(realFailOnTop, { authservId: ID, fromAddress: from }).ok).toBe(false);
  const forgedTop = block(ar("dmarc=pass header.from=news.example.com", "mx.attacker.test"), ar("dmarc=pass header.from=news.example.com"));
  expect(checkTriggerAuth(forgedTop, { authservId: ID, fromAddress: from })).toEqual({ ok: false, reason: "server_id" });
});

test("no Authentication-Results header fails; words in other headers never count", () => {
  expect(checkTriggerAuth(block("Subject: dmarc=pass spf=pass"), { authservId: ID, fromAddress: from })).toEqual({ ok: false, reason: "no_header" });
});

test("without DMARC pass, an aligned SPF pass or an aligned DKIM pass is enough; unaligned ones are not", () => {
  const ok = (body: string) => checkTriggerAuth(block(ar(body)), { authservId: ID, fromAddress: from }).ok;
  expect(ok("dmarc=none; spf=pass smtp.mailfrom=bounce.news.example.com")).toBe(true);
  expect(ok("dmarc=none; dkim=pass header.d=example.com")).toBe(true);
  expect(ok("dmarc=none; spf=pass smtp.mailfrom=evil.test")).toBe(false);
  expect(ok("dmarc=none; dkim=pass header.d=evil.test")).toBe(false);
  expect(ok("dmarc=none; spf=fail smtp.mailfrom=news.example.com")).toBe(false);
  expect(ok("spf=none; dkim=none")).toBe(false);
});

test("a DMARC fail is a fail even when SPF or DKIM passed", () => {
  const raw = block(ar("dmarc=fail header.from=news.example.com; spf=pass smtp.mailfrom=news.example.com; dkim=pass header.d=news.example.com"));
  expect(checkTriggerAuth(raw, { authservId: ID, fromAddress: from })).toEqual({ ok: false, reason: "no_pass" });
});

test("a folded header is read whole", () => {
  const raw = `Authentication-Results: ${ID};\r\n\tdmarc=pass\r\n\theader.from=news.example.com\r\nFrom: <${from}>\r\n\r\n`;
  expect(checkTriggerAuth(raw, { authservId: ID, fromAddress: from }).ok).toBe(true);
});

test("smtp.mailfrom may be a full address, the id may carry a version, and comments never count", () => {
  const ok = (body: string, id = ID) => checkTriggerAuth(block(ar(body, id)), { authservId: ID, fromAddress: from }).ok;
  expect(ok("dmarc=none; spf=pass smtp.mailfrom=bounce@news.example.com")).toBe(true);
  expect(ok("dmarc=none; spf=pass smtp.mailfrom=bounce@evil.test")).toBe(false);
  expect(ok("dmarc=pass header.from=news.example.com", `${ID} 1`)).toBe(true);
  expect(ok("dmarc=none; spf=none (spf=pass smtp.mailfrom=news.example.com)")).toBe(false);
  expect(ok("dmarc=none; spf=pass (comment smtp.mailfrom=news.example.com) smtp.mailfrom=evil.test")).toBe(false);
  expect(ok("dmarc=pass; dmarc=fail")).toBe(false);
});
