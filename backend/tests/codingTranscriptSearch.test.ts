// P3-FO-16-SEARCH: the chat search also finds text inside the person's own coding sessions (prose and tool lines), owner only, only for a person Code admits
// at the adult band, bounded, with no new index. Turns already copied into conversation_turns are found by the existing full-text path and never doubled.
import { beforeEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingSessions, conversations, grants, people } from "@/db/schema";
import { invalidatePass } from "@/lib/filter/passCache";
import { nextHlc } from "@/lib/hlc";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { searchChats } from "@/lib/conversationSearch";
import { setHouseholdSettingValue } from "@/lib/settings";
import { searchCodingTurns } from "@/lib/codingTranscriptSearch";
import { resetDb } from "./reset-db";

const grantCode = (p: PersonRow) => {
  const at = new Date().toISOString();
  db.insert(grants).values({ id: `grant-${crypto.randomBytes(6).toString("hex")}`, person: p.id, action: "use:code", effect: "allow", grantedByPersonId: p.id, createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  invalidatePass(p.id);
};
// Main records no worker kind yet; the Phase 2 column is `worker` (null means the local coder). Added here the way the integration branch has it.
const addWorkerColumn = () => { try { sqlite.exec("ALTER TABLE coding_sessions ADD COLUMN worker text"); } catch { /* already there */ } };
const dropWorkerColumn = () => { try { sqlite.exec("ALTER TABLE coding_sessions DROP COLUMN worker"); } catch { /* not there */ } };
const setWorker = (id: string, worker: string | null) => sqlite.run("UPDATE coding_sessions SET worker = ? WHERE id = ?", [worker, id]);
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

describe("search inside coding sessions", () => {
  test("finds prose and tool lines of an admitted adult's own session, in the conversation that holds it, with a highlighted snippet", () => {
    const sage = person("person-codesearch-sage-aaaaaa"); session("sess-one", sage.id);
    say("sess-one", sage.id, "user", [{ type: "text", text: "Please speed up the humidifier polling loop" }]);
    say("sess-one", sage.id, "agent", [{ type: "text", text: "Done, the loop now backs off." }, { type: "tool", tool: "command", status: "done", summary: "bun test src/humidifier_poll.test.ts" }]);
    const prose = searchChats(sage, "humidifier polling");
    expect(ids(prose)).toEqual(["conv-sess-one"]);
    const hit = prose.messages[0]!;
    expect(hit.conversation_title).toBe("Thermostat work");
    expect(hit.speaker).toBe("user");
    expect(hit.snippet.filter((p) => p.match).map((p) => p.text.toLowerCase())).toContain("humidifier");
    const tool = searchChats(sage, "humidifier_poll.test.ts");
    expect(ids(tool)).toEqual(["conv-sess-one"]);
    expect(tool.messages[0]!.speaker).toBe("assistant");
  });

  test("a turn already copied into conversation_turns is found once, by the existing path", () => {
    const sage = person("person-codesearch-copy-aaaaaaa"); session("sess-copy", sage.id);
    say("sess-copy", sage.id, "user", [{ type: "text", text: "inspect the zebrafish scheduler" }]);
    say("sess-copy", sage.id, "agent", [{ type: "text", text: "ok" }]);
    expect(searchChats(sage, "zebrafish")).toMatchObject({ messages: [{ conversation_id: "conv-sess-copy" }] });
    importCodingTranscript(sage, "sess-copy");
    const after = searchChats(sage, "zebrafish");
    expect(after.messages).toHaveLength(1);
    expect(after.messages[0]!.turn_id).toStartWith("coding:sess-copy:");
  });

  test("find in session narrows to that one chat", () => {
    const sage = person("person-codesearch-narrow-aaaaa"); session("sess-a", sage.id); session("sess-b", sage.id);
    say("sess-a", sage.id, "user", [{ type: "text", text: "quokka cache" }]); say("sess-b", sage.id, "user", [{ type: "text", text: "quokka index" }]);
    expect(ids(searchChats(sage, "quokka")).sort()).toEqual(["conv-sess-a", "conv-sess-b"]);
    expect(ids(searchChats(sage, "quokka", { conversationId: "conv-sess-b" }))).toEqual(["conv-sess-b"]);
  });

  test("never another person's session, even when asked for by id, and never a deleted session", () => {
    const sage = person("person-codesearch-own-aaaaaaaa"); const nova = person("person-codesearch-other-aaaaaa");
    session("sess-nova", nova.id); say("sess-nova", nova.id, "user", [{ type: "text", text: "wombat secret plan" }]);
    session("sess-gone", sage.id, { deletedAt: now }); say("sess-gone", sage.id, "user", [{ type: "text", text: "wombat trashed plan" }]);
    expect(searchChats(sage, "wombat").messages).toEqual([]);
    expect(searchChats(sage, "wombat", { conversationId: "conv-sess-nova" }).messages).toEqual([]);
    // a chat row of Sage's that points at Nova's session finds nothing either
    db.insert(conversations).values({ id: "conv-forged", personId: sage.id, surface: "chat", placement: "chat", mode: "chat", codingSessionId: "sess-nova", title: "x", status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run();
    expect(searchChats(sage, "wombat").messages).toEqual([]);
  });

  test("coding switched off, a teen and a child get no coding hits and no error", () => {
    const sage = person("person-codesearch-off-aaaaaaaa"); session("sess-off", sage.id);
    say("sess-off", sage.id, "user", [{ type: "text", text: "capybara tests" }]); say("sess-off", sage.id, "agent", [{ type: "text", text: "capybara done" }]);
    importCodingTranscript(sage, "sess-off"); // the copy exists too: the existing path must honor the gate as well
    expect(searchChats(sage, "capybara").messages).toHaveLength(1);
    setHouseholdSettingValue("coding.enabled", false);
    expect(searchChats(sage, "capybara")).toMatchObject({ messages: [], chats: [] });
    expect(searchChats(sage, "thermostat").chats).toEqual([]);
    setHouseholdSettingValue("coding.enabled", true);
    for (const role of ["teen", "child"] as const) {
      const kid = person(`person-codesearch-${role}-aaaaaa`, role); session(`sess-${role}`, kid.id);
      say(`sess-${role}`, kid.id, "user", [{ type: "text", text: "capybara homework" }]);
      expect(searchChats(kid, "capybara")).toMatchObject({ messages: [], chats: [] });
    }
  });

  test("a person with Code denied (no use:code pass) finds nothing in sessions they used to own", () => {
    const sage = person("person-codesearch-guest-aaaaaa", "adult"); session("sess-denied", sage.id);
    say("sess-denied", sage.id, "user", [{ type: "text", text: "pangolin report" }]);
    db.update(people).set({ enabled: false }).where(eq(people.id, sage.id)).run();
    const disabled = db.select().from(people).where(eq(people.id, sage.id)).get() as PersonRow;
    expect(searchChats(disabled, "pangolin").messages).toEqual([]);
  });

  test("bounded: only the newest rows are scanned and only a few results come back", () => {
    const sage = person("person-codesearch-bound-aaaaaa"); session("sess-big", sage.id);
    say("sess-big", sage.id, "user", [{ type: "text", text: "ocelot oldest" }]);
    for (let i = 0; i < 6; i++) say("sess-big", sage.id, "user", [{ type: "text", text: `filler ${i}` }]);
    expect(searchCodingTurns(sage, "ocelot", { scanCap: 4 })).toEqual([]);
    expect(searchCodingTurns(sage, "ocelot", { scanCap: 100 })).toHaveLength(1);
    for (let i = 0; i < 5; i++) say("sess-big", sage.id, "user", [{ type: "text", text: `ocelot again ${i}` }]);
    expect(searchCodingTurns(sage, "ocelot", { scanCap: 100, maxResults: 3 })).toHaveLength(3);
  });
  test("the whole answer stays within the page limit, mirrored and uncopied hits together", () => {
    const sage = person("person-codesearch-limit-aaaaaa"); session("sess-lim", sage.id);
    for (let i = 0; i < 4; i++) say("sess-lim", sage.id, "user", [{ type: "text", text: `narwhal note ${i}` }]);
    expect(searchChats(sage, "narwhal", { limit: 2 }).messages).toHaveLength(2);
    expect(searchChats(sage, "narwhal", { limit: 10 }).messages).toHaveLength(4);
    importCodingTranscript(sage, "sess-lim"); // all four copied: the full-text path alone fills the page
    expect(searchChats(sage, "narwhal", { limit: 3 }).messages).toHaveLength(3);
  });
});

describe("a teen with an admin's Code grant: own local-coder sessions only", () => {
  test("a session whose worker kind is not recorded counts as an outside agent: refused", () => {
    dropWorkerColumn(); // as main stands today: no worker kind recorded
    const kid = person("person-codesearchunknownaaaa", "teen"); grantCode(kid); session("sess-unk", kid.id);
    say("sess-unk", kid.id, "user", [{ type: "text", text: "tapir unknown" }]);
    expect(searchChats(kid, "tapir").messages).toEqual([]);
  });
  test("allowed on their own local session; refused on an outside-agent session and on another person's", () => {
    addWorkerColumn();
    const kid = person("person-codesearchteengrantaaa", "teen"); grantCode(kid);
    const adult = person("person-codesearchgrownupaaaaa");
    session("sess-local", kid.id); say("sess-local", kid.id, "user", [{ type: "text", text: "meerkat local" }]);
    session("sess-codex", kid.id); setWorker("sess-codex", "codex"); say("sess-codex", kid.id, "user", [{ type: "text", text: "meerkat outside" }]);
    session("sess-adult", adult.id); say("sess-adult", adult.id, "user", [{ type: "text", text: "meerkat grownup" }]);
    db.insert(conversations).values({ id: "conv-teen-forged", personId: kid.id, surface: "chat", placement: "chat", mode: "chat", codingSessionId: "sess-adult", title: "x", status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run();
    expect(ids(searchChats(kid, "meerkat"))).toEqual(["conv-sess-local"]);
  });
  test("an ungranted teen, a child with a grant and a guest get nothing, and Coding off gives an adult nothing", () => {
    addWorkerColumn();
    const plain = person("person-codesearchungrantedaaa", "teen"); session("sess-plain", plain.id); say("sess-plain", plain.id, "user", [{ type: "text", text: "lemur one" }]);
    const child = person("person-codesearchchildgrantaa", "child"); grantCode(child); session("sess-child", child.id); say("sess-child", child.id, "user", [{ type: "text", text: "lemur two" }]);
    const guest = person("person-codesearchguestaaaaaaaaa", "guest"); grantCode(guest); session("sess-guest", guest.id); say("sess-guest", guest.id, "user", [{ type: "text", text: "lemur three" }]);
    for (const who of [plain, child, guest]) expect(searchChats(who, "lemur")).toMatchObject({ messages: [] });
    const sage = person("person-codesearchcoffadultaaa"); session("sess-sage", sage.id); say("sess-sage", sage.id, "user", [{ type: "text", text: "lemur four" }]);
    expect(searchChats(sage, "lemur").messages).toHaveLength(1);
    setHouseholdSettingValue("coding.enabled", false);
    expect(searchChats(sage, "lemur").messages).toEqual([]);
  });
});
