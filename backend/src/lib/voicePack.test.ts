import { describe, expect, test } from "bun:test";
import { voicePackRows } from "@/lib/voicePack";
import type { TargetEntry } from "@/lib/storeIndex";

const entry = (over: Partial<TargetEntry["custom"]> = {}): TargetEntry => ({ length: 10, hashes: { sha256: "a".repeat(64) }, custom: { source_commit: "abc", signer: "s", min_app: "0.1.0", requires: [], permissions: [], channel: "stable", ...over } });

describe("voice packs from the catalog (VOICES-05)", () => {
  test("only voices/ targets are listed, newest version of each pack, with installed state", () => {
    const rows = voicePackRows({
      "voices/starter-voices/0.1.0": entry(),
      "voices/starter-voices/0.2.0": entry(),
      "plugins/fun/joke/0.1.0": entry(),
      "voices/other-pack/1.0.0": entry({ channel: "beta" }),
    }, (id) => id === "starter-voices");
    expect(rows).toEqual([
      { id: "other-pack", version: "1.0.0", targetPath: "voices/other-pack/1.0.0", channel: "beta", installed: false },
      { id: "starter-voices", version: "0.2.0", targetPath: "voices/starter-voices/0.2.0", channel: "stable", installed: true },
    ]);
  });
  test("a malformed target path is skipped", () => {
    expect(voicePackRows({ "voices/x": entry(), "voices/../x/1.0.0": entry(), "voices/ok/1.0": entry() }, () => false)).toEqual([]);
  });
});
