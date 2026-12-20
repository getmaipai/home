import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const session = readFileSync(resolve(root, "backend/src/lib/duplexSession.ts"), "utf8");
const decision = readFileSync(resolve(root, "docs/design/one-voice-wire-2026-12-20.md"), "utf8");

describe("duplex parity decision", () => {
  test("names every wire message type handled by duplexSession", () => {
    const union = session.match(/export type DuplexMessage =([\s\S]*?);/);
    expect(union).not.toBeNull();
    const group = union?.[1];
    expect(group).toBeDefined();
    const types = [...(group ?? "").matchAll(/\{\s*type:\s*"([^"]+)"/g)].map((match) => match[1]);
    for (const type of new Set(types)) {
      expect(decision, `decision record must account for DuplexMessage type ${type}`).toContain("`" + type + "`");
    }
    expect(decision).toContain("`RobotCommandMessage`");
    expect(decision).toContain("`RobotCueMessage`");
  });
});
