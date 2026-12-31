import { describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { commandOutputPath, forgetSessionOutput, readCommandOutput, sessionOutputBytes, storeCommandOutput, OUTPUT_PART_BYTES } from "@/lib/codingOutputStore";
import { REDACTED, redactCredentials } from "@/lib/codingRedact";

const MB = 1024 * 1024;
// Built from pieces so no scanner reads this file as holding a key.
const token = ["maipai", "A1b2C3d4E5f6", "G7h8J9k0L1m2N3p4Q5r6"].join("_");

describe("full command output (PREP-31 slice 7)", () => {
  test("a 3 MB stream with a token split over two chunks stores 2 MB and no token", () => {
    const line = "compiling module ok\n";
    const filler = line.repeat(Math.ceil((1.5 * MB) / line.length));
    const at = 9; // the token is cut here
    const stored = storeCommandOutput("csess-slice7a", [`${token}\nkey=${token.slice(0, at)}`, `${token.slice(at)} done\n${filler}${filler}${token}\n`])!;
    expect(stored.redacted).toBeGreaterThanOrEqual(3);
    expect(stored.bytes).toBeGreaterThan(2 * OUTPUT_PART_BYTES - 16);
    expect(stored.bytes).toBeLessThan(2 * MB + 200);
    let text = ""; let offset = 0;
    for (;;) {
      const page = readCommandOutput("csess-slice7a", stored.ref, offset)!;
      expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(64 * 1024 + 4);
      text += page.text;
      if (page.next_offset === null) break;
      offset = page.next_offset;
    }
    expect(text).not.toContain(token);
    expect(text).not.toContain(token.slice(at));
    expect(text).toContain(REDACTED);
    expect(text).toContain("middle left out");
    expect(statSync(commandOutputPath("csess-slice7a", stored.ref)).mode & 0o777).toBe(0o600);
  });

  test("binary bytes become a count", () => {
    const stored = storeCommandOutput("csess-slice7b", "a\u0000\u0001\u0002b \u001b[31mred\u001b[0m\n")!;
    expect(readCommandOutput("csess-slice7b", stored.ref)!.text).toBe("a[3 binary bytes]b \u001b[31mred\u001b[0m\n");
  });

  test("the session cap drops the oldest, and a purge removes everything", () => {
    const caps = { sessionBytes: 2500 };
    const first = storeCommandOutput("csess-slice7c", "x".repeat(1000), caps)!;
    const second = storeCommandOutput("csess-slice7c", "y".repeat(1000), caps)!;
    const third = storeCommandOutput("csess-slice7c", "z".repeat(1000), caps)!;
    expect(readCommandOutput("csess-slice7c", first.ref)).toBeNull();
    expect(readCommandOutput("csess-slice7c", second.ref)).not.toBeNull();
    expect(readCommandOutput("csess-slice7c", third.ref)).not.toBeNull();
    expect(sessionOutputBytes("csess-slice7c")).toBe(2000);
    forgetSessionOutput("csess-slice7c");
    expect(existsSync(commandOutputPath("csess-slice7c", third.ref))).toBe(false);
    expect(sessionOutputBytes("csess-slice7c")).toBe(0);
  });

  test("a ref that is not ours reads nothing", () => {
    expect(readCommandOutput("csess-slice7a", "../../etc/passwd")).toBeNull();
  });
});

describe("redaction stays fast on awkward output", () => {
  test("a few MB of assignment-like words does not stall, and a token on a window edge still goes", () => {
    const awkward = "token=".repeat(400_000);
    const started = Date.now();
    storeCommandOutput("csess-slice7d", awkward);
    expect(Date.now() - started).toBeLessThan(20_000);
    for (const pad of [16_384 - 10, 12_288 - 10, 24_576 - 10]) {
      expect(redactCredentials(`${"a ".repeat(pad / 2)}${token} ${"b ".repeat(30_000)}`).text).not.toContain(token.slice(-8));
    }
  }, 60_000);
});
