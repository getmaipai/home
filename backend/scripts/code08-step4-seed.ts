// CODE-08 step 4 transcript driver: runs the real write path (append, streaming edits, approval replacement) on a scratch data dir only.
//   MAIPAI_DATA_DIR=<empty scratch dir> bun run scripts/code08-step4-seed.ts
if (!process.env.MAIPAI_DATA_DIR || /maipai-home|Application Support/.test(process.env.MAIPAI_DATA_DIR)) { console.error("refused: set MAIPAI_DATA_DIR to an empty scratch directory"); process.exit(2); }
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { codingTurnPartsWriteCounts } from "@/lib/codingTurnPartsWriteThrough";
import { setHouseholdSettingValue } from "@/lib/settings";
const now = "2026-12-24T12:00:00.000Z";
db.insert(people).values({ id: "person-seed-owner-aaaaaaaaaaa", displayName: "Seed Owner", role: "owner", avatarSeed: "s", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
const owner = db.select().from(people).where(eq(people.id, "person-seed-owner-aaaaaaaaaaa")).get()! as never;
setHouseholdSettingValue("coding.enabled", true); setCodeTranscriptShadowForTest(true);
const pid = "person-seed-owner-aaaaaaaaaaa";
const text = (t: string): CodingPart => ({ type: "text", text: t });
for (const sid of ["s-one", "s-two"]) {
  db.insert(codingSessions).values({ id: sid, personId: pid, title: sid, repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now, deletedAt: null }).run();
  ensureWorkspaceConversation(owner, sid);
  const add = (role: "user" | "agent" | "system", ...parts: CodingPart[]) => appendCodingMessage({ sessionId: sid, personId: pid, role, parts });
  add("user", text("fix the failing test"));
  importCodingTranscript(owner, sid); // turn rows appear when a chat is opened
  const a = add("agent", text("Looking"));
  for (const t of ["Looking at", "Looking at the test", "Looking at the test run."]) replaceCodingMessageParts(pid, a.id, [text(t)]); // streaming edits
  const ap = add("agent", { type: "approval", request_id: "r1", effect: "run", status: "pending", detail: "bun test" });
  replaceCodingMessageParts(pid, ap.id, [{ type: "approval", request_id: "r1", effect: "run", status: "allowed", detail: "bun test" }]); // approval replacement
  add("agent", { type: "tool", tool: "command", status: "done", summary: "ran tests", exit_code: 0, output: "ok\n" }, { type: "changes", files: [{ path: "a.ts", additions: 2, deletions: 1 }], total: 1 });
  add("system", { type: "usage", input: 120, output: 45 });
  const u2 = add("user", text("thanks, now the lint"));
  importCodingTranscript(owner, sid);
  replaceCodingMessageParts(pid, u2.id, [text("thanks, now the lint please")]); // an edit after its own turn row exists moves the copy to that turn
  const q = add("agent", { type: "question", request_id: "q1", question: "Which config?", options: ["a", "b"] });
  replaceCodingMessageParts(pid, q.id, [{ type: "question", request_id: "q1", question: "Which config?", options: ["a", "b"], answered: "a", suggested: 1 }]);
  add("agent", { type: "stopped", reason: "user" });
}
console.log("write-through counts after real writes:", JSON.stringify(codingTurnPartsWriteCounts()));
