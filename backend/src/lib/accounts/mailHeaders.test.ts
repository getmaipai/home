// MAIL-ANALYZE-01 part E: the mailparser header adapter (after imapflow's header-only fetch) and the mailauth
// verification used only for the flagged sample, through an injected local resolver.
import { describe, expect, test } from "bun:test";
import { HEADER_FIELDS, parseHeaderBlock, verifyAuth } from "./mailHeaders";

const RAW = [
  "From: Shop News <news@shop.example.net>",
  "Subject: Weekly deals",
  "Date: Mon, 07 Dec 2026 10:00:00 +0000",
  "List-Id: <deals.shop.example.net>",
  "List-Unsubscribe: <https://shop.example.net/u/1>, <mailto:unsub@shop.example.net>",
  "List-Unsubscribe-Post: List-Unsubscribe=One-Click",
  "Precedence: bulk",
  "Authentication-Results: mx.example.com; spf=pass smtp.mailfrom=shop.example.net; dkim=pass header.d=shop.example.net; dmarc=pass",
  "",
  "",
].join("\r\n");

describe("parseHeaderBlock", () => {
  test("the fetch asks only for the header fields the analysis needs", () => {
    expect(HEADER_FIELDS).toEqual(expect.arrayContaining(["From", "Subject", "Date", "List-Id", "List-Unsubscribe", "List-Unsubscribe-Post", "Precedence", "Authentication-Results", "Auto-Submitted", "Reply-To"]));
    expect(HEADER_FIELDS).not.toContain("Received");
  });

  test("a header block becomes a HeaderRecord with the raw List-Unsubscribe text, never a body", async () => {
    const r = await parseHeaderBlock(RAW, "m1", "short snippet");
    expect(r).toMatchObject({ id: "m1", address: "news@shop.example.net", subject: "Weekly deals", snippet: "short snippet" });
    expect(r.headers.listId).toBe("<deals.shop.example.net>");
    expect(r.headers.listUnsubscribe).toBe("<https://shop.example.net/u/1>, <mailto:unsub@shop.example.net>");
    expect(r.headers.listUnsubscribePost).toBe("List-Unsubscribe=One-Click");
    expect(r.headers.precedence).toBe("bulk");
    expect(r.headers.authResults).toContain("dkim=pass");
  });

  test("a missing or odd From gives no address, and the snippet is cut to 300 characters", async () => {
    const r = await parseHeaderBlock("Subject: x\r\n\r\n", "m2", "a".repeat(500));
    expect(r.address).toBeUndefined();
    expect(r.snippet).toHaveLength(300);
  });
});

describe("verifyAuth", () => {
  test("DNS goes only through the injected resolver, and an unverifiable message is none or fail, never pass", async () => {
    const asked: string[] = [];
    const resolver = async (name: string) => { asked.push(name); throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); };
    const raw = ["DKIM-Signature: v=1; a=rsa-sha256; d=example.org; s=sel; c=relaxed/relaxed; h=from:subject; bh=AAAA; b=BBBB", "From: a@example.org", "Subject: hi", "", "body", ""].join("\r\n");
    const out = await verifyAuth(raw, { resolver });
    expect(asked.some((n) => n.includes("_domainkey.example.org"))).toBe(true);
    expect(out.dkim).not.toBe("pass");
    expect(out.spf).toBe("none");
  });
});
