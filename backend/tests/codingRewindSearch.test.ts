// CODE-REWIND-04 (docs/design/code-rewind-fork-2026-12-26.md): turns a rewind hides are not found by chat search and are left out of the export; Undo brings them back.
// The marker is written by hand here, in the exact shape lib/codingRewind.ts leaves (a system message holding a `rewind` part).
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, conversations, people } from "@/db/schema";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { searchChats } from "@/lib/conversationSearch";
import { setHouseholdSettingValue } from "@/lib/settings";
import { exportCodingSession } from "@/lib/codingTranscriptExport";
import { resetDb } from "./reset-db";

import type { PersonRow } from "@/types";

const now = "2026-12-22T12:00:00.000Z";
function person(id: string, role: "owner" | "admin" | "adult" | "teen" | "child" | "guest" = "adult"): PersonRow {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
}
function session(id: string, personId: string, opts: { deletedAt?: string | null; chat?: boolean; title?: string } = {}) {
  db.insert(codingSessions).values({ id, personId, title: opts.title ?? "Thermostat work", repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now, deletedAt: opts.deletedAt ?? null } as never).run();
  if (opts.chat !== false) {
    db.insert(conversations).values({ id: `conv-${id}`, personId, surface: "chat", placement: "chat", mode: "chat", codingSessionId: id, untrusted: true, title: opts.title ?? "Thermostat work", status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run();
  }
}
const say = (sid: string, pid: string, role: "user" | "agent", parts: Parameters<typeof appendCodingMessage>[0]["parts"]) => appendCodingMessage({ sessionId: sid, personId: pid, role, parts });
const ids = (r: ReturnType<typeof searchChats>) => r.messages.map((m) => m.conversation_id);


beforeEach(() => {
  resetDb(); setCodeTranscriptShadowForTest(false);
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true);
});
const marker = (sid: string, pid: string, from: number, to: number, undoOf?: string) =>
  appendCodingMessage({ sessionId: sid, personId: pid, role: "system", parts: [{ type: "rewind", from_seq: from, to_seq: to, checkpoint_id: null, safety_checkpoint_id: null, ...(undoOf ? { undo_of: undoOf } : {}) } as never] });
function thread() {
  const sage = person("person-rewindsearch-sage-aaa"); session("sess-rw", sage.id);
  say("sess-rw", sage.id, "user", [{ type: "text", text: "alpha apples please" }]);   // seq 1
  say("sess-rw", sage.id, "agent", [{ type: "text", text: "alpha done" }]);           // seq 2
  say("sess-rw", sage.id, "user", [{ type: "text", text: "bravo bananas please" }]); // seq 3
  say("sess-rw", sage.id, "agent", [{ type: "text", text: "bravo done" }]);           // seq 4
  return sage;
}
const md = (sage: PersonRow) => { const out = exportCodingSession(sage, "sess-rw"); return out.ok ? out.body : `ERR ${out.error}`; };

describe("rewound turns in search and export (CODE-REWIND-04)", () => {
  for (const copied of [false, true]) {
    test(`${copied ? "a turn the chat copy holds" : "a turn only in the transcript"}: found, then not found after a rewind and left out of the export, then found again after Undo`, () => {
      const sage = thread();
      if (copied) importCodingTranscript(sage, "sess-rw");
      expect(ids(searchChats(sage, "bravo bananas"))).toEqual(["conv-sess-rw"]);
      expect(md(sage)).toContain("bravo bananas");
      const rewind = marker("sess-rw", sage.id, 3, 4);
      expect(searchChats(sage, "bravo bananas").messages).toEqual([]);
      expect(md(sage)).not.toContain("bravo bananas"); expect(md(sage)).not.toContain("bravo done");
      expect(ids(searchChats(sage, "alpha apples"))).toEqual(["conv-sess-rw"]); // the kept part is still found
      expect(md(sage)).toContain("alpha apples");
      marker("sess-rw", sage.id, 3, 4, rewind.id); // Undo
      expect(ids(searchChats(sage, "bravo bananas"))).toEqual(["conv-sess-rw"]);
      expect(md(sage)).toContain("bravo bananas");
    });
  }
  test("a message sent after the rewind is found; a second rewind hides only its own range", () => {
    const sage = thread();
    marker("sess-rw", sage.id, 3, 4);
    say("sess-rw", sage.id, "user", [{ type: "text", text: "charlie cherries please" }]); // seq 6
    say("sess-rw", sage.id, "agent", [{ type: "text", text: "charlie done" }]);
    expect(ids(searchChats(sage, "charlie cherries"))).toEqual(["conv-sess-rw"]);
    marker("sess-rw", sage.id, 6, 7);
    expect(searchChats(sage, "charlie cherries").messages).toEqual([]);
    expect(md(sage)).toContain("alpha apples"); expect(md(sage)).not.toContain("charlie");
  });
});
