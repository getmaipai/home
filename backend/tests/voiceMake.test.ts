import { beforeEach, afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { clonedVoicesDir } from "@/lib/paths";
import { conversionIndexPath, conversionModelPath, listClonedVoices } from "@/lib/clonedVoices";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { finishConvertedVoice, stackMake } from "@/lib/voiceMake";
import type { StackClient } from "@/lib/stack/client";
import type { PersonRow } from "@/types";

const wav = (() => { const b = new Uint8Array(44 + 2000); const v = new DataView(b.buffer); b.set([82, 73, 70, 70], 0); v.setUint32(4, b.length - 8, true); b.set([87, 65, 86, 69, 102, 109, 116, 32], 8); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 24000, true); v.setUint32(28, 48000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); b.set([100, 97, 116, 97], 36); v.setUint32(40, 2000, true); return b; })();
function member(): PersonRow {
  const row = { id: "person-maker", displayName: "Maker", nickname: null, birthdate: null, role: "adult", avatarSeed: "s", source: "manual", localOnly: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null, hlc: "1700000000000:0:testfix" };
  db.insert(people).values(row as never).run();
  return row as unknown as PersonRow;
}
const fake = (answers: Record<string, () => Response>): StackClient => ({ voiceMakeCall: async (_method: string, path: string) => (answers[path] ?? (() => new Response("{}", { status: 404 })))() }) as unknown as StackClient;
beforeEach(() => { resetDb(); if (existsSync(clonedVoicesDir)) for (const f of readdirSync(clonedVoicesDir)) rmSync(join(clonedVoicesDir, f), { force: true }); });
afterEach(() => __setStackClientForTests(null));

test("a finished training becomes one household voice with its converter attached", async () => {
  __setStackClientForTests(fake({
    "/v1/voice/prepare/ds-1/reference": () => new Response(wav, { status: 200, headers: { "content-type": "audio/wav" } }),
    "/v1/voice/train/job-1/model": () => new Response("model-bytes", { status: 200 }),
    "/v1/voice/train/job-1/index": () => new Response("index-bytes", { status: 200 }),
  }));
  const result = await finishConvertedVoice(member(), { job: "job-1", dataset: "ds-1", label: "  My voice " });
  expect(result.ok).toBe(true);
  const voice = listClonedVoices().find((entry) => entry.label === "My voice")!;
  expect(voice).toBeTruthy();
  expect(existsSync(conversionModelPath(voice.id)) && existsSync(conversionIndexPath(voice.id))).toBe(true);
});
test("a converter the Stack no longer holds saves nothing and says what to do", async () => {
  __setStackClientForTests(fake({ "/v1/voice/prepare/ds-1/reference": () => new Response(wav, { status: 200 }) }));
  const result = await finishConvertedVoice(member(), { job: "job-1", dataset: "ds-1", label: "Gone" });
  expect(result).toMatchObject({ ok: false, status: 404 });
  expect(listClonedVoices()).toHaveLength(0);
});
test("a Stack without voice making answers in plain words", async () => {
  __setStackClientForTests({} as StackClient);
  const result = await stackMake("GET", "/v1/voice/train/job-1");
  expect(result).toMatchObject({ ok: false, status: 503 });
});
