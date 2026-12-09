// GROUNDED-ANSWERS-01: code decides the verdict, never the model. These cover the pure half: parsing the engine's answer and checking each
// quote against the numbered sources.
import { describe, expect, test } from "bun:test";
import { VERDICT_MIN_QUOTE_CHARS, anyPageRead, groundingReaskInstruction, hasQuotableEvidence, normalizeForQuote, parseVerdict, unbackedClaims, verdictEvidence, type VerdictClaim } from "@/lib/turnMachine/supportVerdict";
import { outcomeOf } from "@/lib/turnContext";

const claim = (over: Partial<VerdictClaim>): VerdictClaim => ({ claim: "a claim", source: 1, quote: "hosted on a Raspberry Pi 4", same_subject: true, labeled_unverified: false, ...over });
const EVIDENCE = [
  "Reachy Mini Lite. The Lite variant connects to a computer by USB-C.",
  "Wireless System Services. The autonomous Wireless variant (hosted on a Raspberry Pi 4)\n  runs these services.",
];

describe("normalizeForQuote", () => {
  test("folds whitespace, case, curly quotes and dashes", () => {
    expect(normalizeForQuote("  The\u00a0“Wireless”\n\tvariant \u2013 USB\u200b-C  ")).toBe("the \"wireless\" variant - usb-c");
  });
});

describe("parseVerdict", () => {
  const good = JSON.stringify({ claims: [{ claim: "x", source: 2, quote: "hosted on a Raspberry Pi 4", same_subject: true, labeled_unverified: false }] });
  test("reads the object the schema asks for, even with words around it", () => {
    expect(parseVerdict(good)).toEqual([{ claim: "x", source: 2, quote: "hosted on a Raspberry Pi 4", same_subject: true, labeled_unverified: false }]);
    expect(parseVerdict(`Here you go: ${good}`)).toHaveLength(1);
  });
  test("keeps at most three claims", () => {
    const four = JSON.stringify({ claims: [1, 2, 3, 4].map((n) => ({ claim: `c${n}`, source: 1, quote: "q", same_subject: true, labeled_unverified: false })) });
    expect(parseVerdict(four)).toHaveLength(3);
  });
  test("anything else is no verdict", () => {
    for (const text of ["", "yes", "{", "{\"claims\":\"no\"}", "{\"claims\":[{\"claim\":\"x\"}]}", "{\"claims\":[null]}"]) expect(parseVerdict(text)).toBeNull();
  });
});

describe("unbackedClaims", () => {
  test("a verbatim quote from the cited source about the exact subject is backed, whitespace and case aside", () => {
    expect(unbackedClaims([claim({ source: 2, quote: "Hosted on a   raspberry pi 4" })], EVIDENCE)).toEqual([]);
  });
  test("an invented port table has no quote in its source", () => {
    const out = unbackedClaims([claim({ claim: "two USB-A ports", source: 2, quote: "two USB-A ports and USB 3.0 on the Raspberry Pi 4" })], EVIDENCE);
    expect(out).toEqual([{ claim: "two USB-A ports", reason: "quote_not_in_source" }]);
  });
  test("an ellipsis shortens a quote, but every piece must still be in the source", () => {
    expect(unbackedClaims([claim({ source: 2, quote: "\"Wireless System Services\"... hosted on a Raspberry Pi 4" })], EVIDENCE)).toEqual([]);
    expect(unbackedClaims([claim({ source: 2, quote: "Wireless System Services... two USB-A ports on the board" })], EVIDENCE)[0]?.reason).toBe("quote_not_in_source");
    expect(unbackedClaims([claim({ source: 2, quote: "hosted... Pi" })], EVIDENCE)[0]?.reason).toBe("no_quote");
  });
  test("a quote that exists in a different source than the one cited is not backed", () => {
    expect(unbackedClaims([claim({ source: 1, quote: "hosted on a Raspberry Pi 4" })], EVIDENCE)[0]?.reason).toBe("quote_not_in_source");
  });
  test("a real quote from a sibling variant is not backed", () => {
    expect(unbackedClaims([claim({ source: 1, quote: "connects to a computer by USB-C", same_subject: false })], EVIDENCE)).toEqual([{ claim: "a claim", reason: "other_subject" }]);
  });
  test("no source, an empty quote and a one-word quote are not backed", () => {
    expect(unbackedClaims([claim({ source: 0 })], EVIDENCE)[0]?.reason).toBe("no_source");
    expect(unbackedClaims([claim({ source: 9 })], EVIDENCE)[0]?.reason).toBe("no_source");
    expect(unbackedClaims([claim({ quote: "" })], EVIDENCE)[0]?.reason).toBe("no_quote");
    expect("USB-C".length).toBeLessThan(VERDICT_MIN_QUOTE_CHARS);
    expect(unbackedClaims([claim({ quote: "USB-C" })], EVIDENCE)[0]?.reason).toBe("no_quote");
  });
  test("a claim the reply itself labels as from memory is neither backed nor unbacked", () => {
    expect(unbackedClaims([claim({ source: 0, quote: "", labeled_unverified: true })], EVIDENCE)).toEqual([]);
  });
  test("a source with no text cannot be checked, so a claim citing only it is left alone", () => {
    expect(unbackedClaims([claim({ source: 2, quote: "anything at all, here" })], ["text", ""])).toEqual([]);
  });
  test("one backed claim does not hide an unbacked one", () => {
    const out = unbackedClaims([claim({ source: 2 }), claim({ claim: "Model B", source: 2, quote: "it is a Raspberry Pi 4 Model B board" })], EVIDENCE);
    expect(out.map((o) => o.claim)).toEqual(["Model B"]);
  });
});

describe("the evidence a verdict reads", () => {
  const search = (data: unknown, sources: { url: string }[]) => ({ ...outcomeOf({ callId: "c1", packageId: "websearch", status: "succeeded", via: "tool_call", args: {}, durationMs: 1 }), result: { actions: [], data } as never, sources: sources.map((s) => ({ id: s.url, kind: "web", title: "T", url: s.url, site: "x", snippet: "s", source: "websearch", created_at: "2026-12-09T00:00:00Z", hlc: "h" })) as never });
  const rows = [{ title: "Lite", url: "https://a.test/1", snippet: "The Lite variant connects by USB-C." }, { title: "Wireless", url: "https://a.test/2", snippet: "hosted on a Raspberry Pi 4" }];

  test("is the page text where a page was read and the snippet where not, in citation order", () => {
    const outcome = search({ rows, pages: [{ url: "https://a.test/2", title: "Wireless", text: "Full page: the CM4 head board." }] }, [{ url: "https://a.test/1" }, { url: "https://a.test/2" }]);
    const evidence = verdictEvidence([outcome]);
    expect(evidence[0]).toContain("connects by USB-C");
    expect(evidence[1]).toContain("CM4 head board");
    expect(hasQuotableEvidence([outcome])).toBe(true);
    expect(anyPageRead([outcome])).toBe(true);
    expect(anyPageRead([search({ rows }, [{ url: "https://a.test/1" }])])).toBe(false);
  });
  test("a turn with nothing to quote has no verdict to run", () => {
    expect(hasQuotableEvidence([])).toBe(false);
    expect(hasQuotableEvidence([search({ rows: [] }, [])])).toBe(false);
  });
});

describe("the re-ask", () => {
  test("names each claim, says when no page was read, and carries no wording for the reply", () => {
    const text = groundingReaskInstruction([{ claim: "two USB-A ports", reason: "quote_not_in_source" }], false);
    expect(text).toContain("two USB-A ports");
    expect(text).toContain("No page was read");
    expect(groundingReaskInstruction([{ claim: "x", reason: "no_source" }], true)).not.toContain("No page was read");
  });
});
