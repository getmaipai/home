// MAIL-ANALYZE-01 part A: the pure, offline scam signals. No network, no model.
import { describe, expect, test } from "bun:test";
import { linkHosts, linkMismatch, lookalikeOf, parseAuthResults, registeredDomain } from "./mailSignals";

describe("mailSignals", () => {
  test("parseAuthResults reads spf, dkim and dmarc verdicts from a provider header", () => {
    const h = "mx.example.com; spf=pass smtp.mailfrom=a.com; dkim=fail header.d=a.com; dmarc=none header.from=a.com";
    expect(parseAuthResults(h)).toEqual({ spf: "pass", dkim: "fail", dmarc: "none" });
    expect(parseAuthResults(undefined)).toEqual({ spf: "none", dkim: "none", dmarc: "none" });
    expect(parseAuthResults("x; spf=softfail; dkim=pass; dmarc=fail").spf).toBe("fail");
  });

  test("registeredDomain uses the public suffix list", () => {
    expect(registeredDomain("mail.shop.example.co.uk")).toBe("example.co.uk");
    expect(registeredDomain("localhost")).toBeNull();
  });

  test("lookalikeOf finds near misses and homoglyphs of known domains, never an exact match", () => {
    const known = ["paypal.com", "microsoft.com", "example.com"];
    expect(lookalikeOf("paypa1.com", known)).toBe("paypal.com");
    expect(lookalikeOf("rnicrosoft.com", known)).toBe("microsoft.com");
    expect(lookalikeOf("examplle.com", known)).toBe("example.com");
    expect(lookalikeOf("paypal.com", known)).toBeNull();
    expect(lookalikeOf("totally-different.org", known)).toBeNull();
  });

  test("linkHosts lists link hosts from text without fetching anything", () => {
    expect(linkHosts("see http://a.example.com/x and https://Evil.test/y?z=1 or mailto:x@y.com")).toEqual(["a.example.com", "evil.test"]);
    expect(linkHosts("no links here")).toEqual([]);
  });

  test("linkMismatch returns link hosts outside the sender's registered domain", () => {
    expect(linkMismatch("bank.com", ["login.bank.com", "evil.test"])).toEqual(["evil.test"]);
    expect(linkMismatch("bank.com", [])).toEqual([]);
  });
});
