// PERCEPT-26: one sentence comes back, and a clip with a private screen is refused.
import { beforeEach, expect, test } from "bun:test";
import { runIdentifyVideo } from "@/lib/identifyVideo";
import type { VideoDeps } from "@/lib/perception/chatVideo";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
const actor = { id: "person-sage", role: "owner", displayName: "Sage", birthdate: null } as unknown as PersonRow;
const deps = (screen: string): VideoDeps => ({
  companion: null,
  now: () => 0,
  split: async () => ({ frames: [new Uint8Array([1])], audio: null }),
  transcribe: async () => "",
  fingerprint: async () => ({ model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), dim: 4, embedding: [1, 0, 0, 0] }),
  screen: { classify: async () => screen as never, readText: async () => ({ lines: [], language: "en" }) },
  search: async () => null,
  maySearch: () => false,
  mayName: () => true,
});

test("an unknown thing is said to be unknown", async () => {
  expect((await runIdentifyVideo({ companion: null, actor, video: new Uint8Array([0]) }, deps("media"))).toLowerCase()).toContain("do not recognise");
});

test("a private screen is refused", async () => {
  expect((await runIdentifyVideo({ companion: null, actor, video: new Uint8Array([0]) }, deps("private"))).toLowerCase()).toContain("will not look");
});
