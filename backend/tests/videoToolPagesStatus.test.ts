import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";
import { makingNotice } from "@/lib/failureCopy";
import { PageNodeSchema } from "@/kit/schema/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { installFakeVideoStack, type FakeVideoStack } from "./videoFixture";
import { __resetVideoAdapterCacheForTests } from "@/lib/videos/adapters";

const pages = ["captions", "swap", "voiceover", "talking-avatar"];
let fake: FakeVideoStack;

async function adult() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const made = await owner.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" });
  const person = await made.json() as { id: string };
  const client = new TestClient();
  await client.post("/api/auth/verify-secret", { personId: person.id, secret: "0000" });
  return client;
}

function deepBar(nodes: any[]): any {
  for (const node of nodes) {
    if (node?.type === "prompt_bar") return node;
    for (const key of ["main", "aside", "children"]) {
      const found = node?.[key] ? deepBar(node[key]) : undefined;
      if (found) return found;
    }
  }
}

beforeEach(() => { resetDb(); __resetVideoAdapterCacheForTests(); fake = installFakeVideoStack(); });
afterEach(() => { fake.restore(); __setVideoStatusForTests(undefined); });

describe("video edit tool engine status", () => {
  test("ready tools have no disabled note; mode change is a blocked status", async () => {
    const client = await adult();
    __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "ready" }));
    for (const pageId of pages) {
      const ready = await client.get(`/api/plugins/video/pages/${pageId}`);
      expect(ready.status).toBe(200);
      const readyPage = await ready.json() as any;
      expect(PageNodeSchema.safeParse(readyPage).success).toBe(true);
      const readyBar = deepBar(readyPage.body);
      expect(readyBar.status).toBeUndefined();
      expect(JSON.stringify(readyBar)).not.toContain("starts again by itself");

      __setVideoStatusForTests({ ...readyVideoStatusForTests({ ltx25: "ready" }), state: "running", phase: "coding", code: "coding_mode", reason: "coding_mode" } as any);
      const paused = await client.get(`/api/plugins/video/pages/${pageId}`);
      const pausedPage = await paused.json() as any;
      const pausedBar = deepBar(pausedPage.body);
      expect(pausedBar.status).toEqual({ state: "blocked", text: makingNotice("video", "unavailable", "mode_change")!.adult, remedy_label: "Settings, AI and media, AI and models", remedy_action: { navigate: { to: "/settings/ai-media/models" } } });
      expect(pausedBar.status.remedy_action.navigate.to).toBe("/settings/ai-media/models");
      __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "ready" }));
    }
  });
});
