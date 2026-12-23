// INTEG-P1: a discovered Home Assistant card offers an address a person can open, never a link-local IPv6 one.
import { describe, expect, test } from "bun:test";
import { reachableHost } from "@/lib/connectors/definitions/homeAssistant";

describe("discovered address", () => {
  test("link-local ipv6 is never the card address", () => {
    expect(reachableHost({ host: "ha.local.", addresses: ["fe80::1", "198.51.100.7"] })).toBe("198.51.100.7");
    expect(reachableHost({ host: "ha.local.", addresses: ["fe80::1"] })).toBe("ha.local");
    expect(reachableHost({ host: "ha.local.", addresses: ["fe80::1", "2001:db8::7"] })).toBe("[2001:db8::7]");
  });
});
