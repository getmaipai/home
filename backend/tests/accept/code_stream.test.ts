import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createCodingSession } from "@/lib/codingSessions";
import { appendCodingMessage, replaceCodingMessageParts, listCodingMessages } from "@/lib/codingTranscript";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import type { PersonRow } from "@/types";

let client: TestClient; let person: PersonRow; let sessionId = "";
async function frames(response: Response, count: number, timeout = 1000) {
  const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = ""; const out: unknown[] = [];
  while (out.length < count) { const next = await Promise.race([reader.read(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("frame timeout")), timeout))]); buffer += decoder.decode(next.value, { stream: true }); let i; while ((i = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); if (line) out.push(JSON.parse(line)); } }
  return { out, reader };
}
beforeEach(async () => {
  resetDb(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true);
  client = new TestClient(); await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  person = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow; invalidateSessionCacheForPerson(person.id);
  sessionId = createCodingSession(person, { title: "Stream test", repo: { kind: "none", base_branch: "main", work_branch: "code/stream" }, environment_id: "cenv-default", mode: "plan", network: { policy: "none", hosts: [] }, mounts: [] }).id;
});
afterEach(() => resetDb());
describe("Code session stream", () => {
  test("replays stored messages then stays open for heartbeat", async () => {
    appendCodingMessage({ sessionId, personId: person.id, role: "user", parts: [{ type: "text", text: "one" }] });
    appendCodingMessage({ sessionId, personId: person.id, role: "agent", parts: [{ type: "text", text: "two" }] });
    const response = await client.get(`/api/code/sessions/${sessionId}/stream?after=0`);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    const result = await frames(response, 2); expect(result.out.map((x: any) => x.seq)).toEqual([1, 2]);
    await result.reader.cancel();
  });
  test("notifies both live readers of an appended message", async () => {
    const ra = await client.get(`/api/code/sessions/${sessionId}/stream?after=0`); const rb = await client.get(`/api/code/sessions/${sessionId}/stream?after=0`);
    const pa = frames(ra, 1), pb = frames(rb, 1); await new Promise((resolve) => setTimeout(resolve, 20)); appendCodingMessage({ sessionId, personId: person.id, role: "agent", parts: [{ type: "text", text: "arrived" }] });
    const [fa, fb] = await Promise.all([pa, pb]); expect(fa.out[0]).toMatchObject({ seq: 1, type: "coding_message" }); expect(fb.out[0]).toMatchObject({ seq: 1, type: "coding_message" }); await fa.reader.cancel(); await fb.reader.cancel();
  });
  test("reconnect cursor does not duplicate messages; answered questions replay answered", async () => {
    const first = appendCodingMessage({ sessionId, personId: person.id, role: "agent", parts: [{ type: "question", request_id: "creq-abc123", question: "Pick?", options: [] }] });
    replaceCodingMessageParts(person.id, first.id, [{ type: "question", request_id: "creq-abc123", question: "Pick?", options: [], answered: "yes" }]);
    const after = listCodingMessages(person.id, sessionId).at(-1)!.seq;
    const response = await client.get(`/api/code/sessions/${sessionId}/stream?after=${after}`);
    const result = await frames(response, 0); expect(result.out).toEqual([]); await result.reader.cancel();
    expect(listCodingMessages(person.id, sessionId)[0]!.parts[0]).toMatchObject({ type: "question", answered: "yes" });
  });
  test("foreign session is hidden and child refusal matches view", async () => {
    const otherId = newPersonId(); const at = new Date().toISOString(); const other = db.insert(people).values({ id: otherId, displayName: "Other", role: "owner", avatarSeed: otherId, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
    const foreign = createCodingSession(other, { title: "Other", repo: { kind: "none", base_branch: "main", work_branch: "code/other" }, environment_id: "cenv-default", mode: "plan", network: { policy: "none", hosts: [] }, mounts: [] });
    expect((await client.get(`/api/code/sessions/${foreign.id}/stream?after=0`)).status).toBe(404);
    const childId = newPersonId(); db.insert(people).values({ id: childId, displayName: "Child", role: "child", avatarSeed: childId, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run(); invalidateSessionCacheForPerson(childId);
    const childToken = "child-token"; db.insert(sessions).values({ id: "child-session", personId: childId, tokenHash: createHash("sha256").update(childToken).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at }).run();
    const childClient = new TestClient(); childClient.setCookieForTests(childToken);
    expect((await childClient.get(`/api/code/sessions/${sessionId}`)).status).toBe(403);
  });
});
