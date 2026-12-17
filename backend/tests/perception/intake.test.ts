import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { takeIn, type SourceDescription } from "@/lib/perception/intake";

const at = "2026-12-17T12:00:00.000Z";
const robot: SourceDescription = { id: "source-robot-1", kind: "robot", can: { see: true, hear: true, aim: "head_body", over_time: false } };
const upload: SourceDescription = { id: "source-upload-1", kind: "chat_upload", can: { see: true, hear: false, aim: "none", over_time: false } };
const jpeg = new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9]);

describe("one intake for every source (PERCEPT-17)", () => {
  test("a robot look and a chat picture become the same observation", () => {
    const a = takeIn(robot, { media: "picture", at, bytes: jpeg });
    const b = takeIn(upload, { media: "picture", at, bytes: jpeg });
    expect(Object.keys(a).sort()).toEqual(["at", "bytes", "can", "language", "media", "source_id"]);
    expect({ ...a, source_id: "", can: null }).toEqual({ ...b, source_id: "", can: null });
    expect(a.language).toBeNull();
    expect("kind" in a).toBe(false);
  });
  test("a source cannot hand in what it cannot do, an empty input, or a bad time", () => {
    expect(() => takeIn(upload, { media: "sound", at, bytes: jpeg })).toThrow(/hear/);
    expect(() => takeIn(robot, { media: "picture", at, bytes: new Uint8Array(0) })).toThrow();
    expect(() => takeIn(robot, { media: "picture", at: "yesterday", bytes: jpeg })).toThrow();
    expect(() => takeIn({ ...robot, id: "nope" }, { media: "picture", at, bytes: jpeg })).toThrow();
  });
  test("nothing downstream of the intake reads the source kind", () => {
    const dir = join(import.meta.dir, "..", "..", "src", "lib", "perception");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".ts") && n !== "intake.ts")) {
      expect(readFileSync(join(dir, name), "utf8")).not.toMatch(/\.kind\s*[!=]==?\s*["'](robot|ptz_camera|fixed_camera|still|chat_upload)["']/);
    }
  });
});
