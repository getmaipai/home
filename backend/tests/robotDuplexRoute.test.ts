import { describe, expect, test } from "bun:test";
import { robotSessionMayReach } from "@/middleware/auth";

describe("a robot's session and full-duplex voice", () => {
  test("a robot may open the voice socket, and only that", () => {
    expect(robotSessionMayReach("GET", "/api/voice/duplex", ["mic"])).toBe(true);
    expect(robotSessionMayReach("POST", "/api/voice/duplex", ["mic"])).toBe(false);
    expect(robotSessionMayReach("GET", "/api/voice/duplex/other", ["mic"])).toBe(false);
  });
});
