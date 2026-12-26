import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, conversations, people } from "@/db/schema";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { codeAllowed } from "@/lib/coding/chatTool";
import { audienceBand } from "@/lib/audience";
import { setHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

/** Pins what each kind of person gets from the Code age gates, so the helper migration of codingTranscriptImport, codingPartsFirst, codingBridge and chatTool cannot change it. */
const now = "2026-12-22T12:00:00.000Z";
type Kind = { name: string; role: string; controls: "child" | "teen" | "adult" | null };
const KINDS: Kind[] = [
  { name: "owner", role: "owner", controls: null }, { name: "admin", role: "admin", controls: null }, { name: "adult", role: "adult", controls: null },
  { name: "teen", role: "teen", controls: null }, { name: "child", role: "child", controls: null },
  { name: "guest-adult", role: "guest", controls: "adult" }, { name: "guest-teen", role: "guest", controls: "teen" }, { name: "guest-child", role: "guest", controls: "child" },
];
function make(kind: Kind): PersonRow {
  const id = `person-agepin${KINDS.indexOf(kind)}aaaaaaaa`;
  db.insert(people).values({ id, displayName: id, role: kind.role as never, controls: kind.controls as never, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()!;
}
function session(id: string, personId: string) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: { kind: "none", base_branch: "main", work_branch: "work" }, environmentId: "cenv-local1", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:testaa", updatedAt: now, deletedAt: null }).run();
}
beforeEach(() => { resetDb(); setCodeTranscriptShadowForTest(false); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

describe("Code age gates, pinned per person kind", () => {
  test("transcript import copies only for an adult band", () => {
    const result: Record<string, number> = {};
    for (const kind of KINDS) {
      const actor = make(kind); const sid = `csess-imp${KINDS.indexOf(kind)}aaaa`; session(sid, actor.id);
      appendCodingMessage({ sessionId: sid, personId: actor.id, role: "user", parts: [{ type: "text", text: "q" }] });
      appendCodingMessage({ sessionId: sid, personId: actor.id, role: "agent", parts: [{ type: "text", text: "a" }] });
      db.insert(conversations).values({ id: `conv-agepin${KINDS.indexOf(kind)}aaaaaaaaaaaaaaaa`, personId: actor.id, surface: "chat", placement: "chat", mode: "chat", codingSessionId: sid, title: "t", status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run();
      result[kind.name] = importCodingTranscript(actor, sid).imported;
    }
    expect(result).toEqual({ owner: 1, admin: 1, adult: 1, teen: 0, child: 0, "guest-adult": 1, "guest-teen": 0, "guest-child": 0 });
  });
  test("an attached Code session in chat is offered only to the plain adult role with an adult band", () => {
    const got: Record<string, boolean> = {};
    for (const kind of KINDS) {
      const actor = make(kind); const sid = `csess-att${KINDS.indexOf(kind)}aaaa`; session(sid, actor.id);
      got[kind.name] = codeAllowed({ actor, band: audienceBand(actor), surface: "chat", surfaceClass: "written", spoken: false, bare: false, temporary: false, attachedSessionId: sid });
    }
    expect(got).toEqual({ owner: false, admin: false, adult: true, teen: false, child: false, "guest-adult": false, "guest-teen": false, "guest-child": false });
  });
});
