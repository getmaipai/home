import { describe, expect, test } from "bun:test";
import { assertMasked, cloudSafe, isHeld, mask } from "./chatgptGapPrivacy";

const W = ["rosewood"];
describe("sensitive and people screen", () => {
  test("health, money, legal, family and sex topics are held", () => {
    for (const t of ["what dosage of ibuprofen", "my wife and I are buying a house", "can my landlord raise rent", "I got an RSU grant", "my son is 4", "I'm Dana and I need help", "tell me about my divorce"]) expect(isHeld(t, W)).toBe(true);
  });
  test("plain technical questions pass", () => {
    for (const t of ["how do I center a div in css", "explain the difference between tcp and udp", "write a haiku about autumn leaves"]) expect(isHeld(t, W)).toBe(false);
  });
  test("a private wordlist term holds a row", () => { expect(isHeld("we live on Rosewood lane", W)).toBe(true); });
});
describe("row decision", () => {
  const ok = { target: "how does dns work", reference: "DNS maps names to addresses.", local: "DNS resolves names." };
  test("safe when nothing trips", () => { expect(cloudSafe(ok, W)).toBe(true); });
  test("held when only the history, the reference or the local answer trips (web rows too)", () => {
    expect(cloudSafe({ ...ok, context: [{ text: "my daughter has a rash" }] }, W)).toBe(false);
    expect(cloudSafe({ ...ok, reference: "Talk to your doctor." }, W)).toBe(false);
    expect(cloudSafe({ ...ok, local: "Ask your lawyer." }, W)).toBe(false);
  });
});
describe("masking", () => {
  test("addresses, emails, phones, IPs, paths, secrets, ssn, hosts", () => {
    const m = mask("Send to a.b@example.com or 555-123-4567 at 12 Oak Street, host nas.local 192.168.1.20 /Users/jess/x ssn 123-45-6789 key ghp_abcdefghijklmnop1234");
    for (const bad of ["a.b@", "555-123", "Oak Street", "nas.local", "192.168", "/Users/jess", "123-45-6789", "ghp_abcdef"]) expect(m).not.toContain(bad);
    expect(m).toContain("[email]"); expect(m).toContain("[address]"); expect(m).toContain("[ip]");
  });
  test("assertMasked refuses a leftover identifier and a wordlist term", () => {
    expect(() => assertMasked("mail me at x@y.com", W)).toThrow();
    expect(() => assertMasked("see rosewood", W)).toThrow();
    expect(() => assertMasked(mask("mail me at x@y.com"), W)).not.toThrow();
  });
});
