import { describe, expect, test } from "bun:test";
import { findSensitive } from "@/lib/redactPii";

describe("findSensitive (SENSITIVE-01)", () => {
  test("a valid test card number is found, spaced or dashed", () => {
    expect(findSensitive("pay with 4111 1111 1111 1111 please")).toEqual([{ kind: "payment_card", count: 1 }]);
    expect(findSensitive("5555-5555-5555-4444 and 378282246310005")).toEqual([{ kind: "payment_card", count: 2 }]);
  });
  test("a 16-digit order number is not", () => {
    expect(findSensitive("Order 1234567890123456 shipped")).toEqual([]);
    expect(findSensitive("tracking 4111111111111112")).toEqual([]);
  });
  test("bank and ID shapes need their checksum", () => {
    expect(findSensitive("GB82 WEST 1234 5698 7654 32")).toEqual([{ kind: "iban", count: 1 }]);
    expect(findSensitive("GB00 WEST 1234 5698 7654 32")).toEqual([]);
    expect(findSensitive("ssn 123-45-6789")).toEqual([{ kind: "us_ssn", count: 1 }]);
    expect(findSensitive("000-12-3456")).toEqual([]);
    expect(findSensitive("routing number 021000021")).toEqual([{ kind: "us_routing_number", count: 1 }]);
    expect(findSensitive("routing number 021000022")).toEqual([]);
  });
  test("a card after a reference number or a word-dash is still found; an IBAN before a word too", () => {
    expect(findSensitive("Ref 12 4111111111111111")).toEqual([{ kind: "payment_card", count: 1 }]);
    expect(findSensitive("room 305 4111 1111 1111 1111")).toEqual([{ kind: "payment_card", count: 1 }]);
    expect(findSensitive("Visa-4111111111111111")).toEqual([{ kind: "payment_card", count: 1 }]);
    expect(findSensitive("ES91 2100 0418 4502 0005 1332 for rent")).toEqual([{ kind: "iban", count: 1 }]);
  });
  test("ordinary text and phone numbers are clean", () => {
    expect(findSensitive("call 555-123-4567 at 10:30, room 4111")).toEqual([]);
  });
});
