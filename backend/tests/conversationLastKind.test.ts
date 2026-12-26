// The chat list tells the sidebar what the last activity of each chat was: chat, code, picture, video, song or voice. Read side only, from parts the turn already holds.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import { listConversationPage } from "@/lib/conversationHistory";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

const now = "2026-12-22T12:00:00.000Z";
beforeEach(() => resetDb());
function adult(): PersonRow {
  db.insert(people).values({ id: "person-lkadult", displayName: "Sage", role: "owner", avatarSeed: "lk", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:t" }).run();
  return db.select().from(people).where(eq(people.id, "person-lkadult")).get()! as PersonRow;
}
function chat(id: string, over: { surface?: string; code?: boolean; turns: { text?: string; media?: unknown; audio?: unknown; plugin?: string; blocks?: unknown }[]; music?: boolean; video?: boolean }) {
  if (over.code) sqlite.query("INSERT INTO coding_sessions (id, person_id, title, repo, environment_id, mode, ledger, state, unattended_cycles, tier, network, usage, changes, created_at, last_activity_at, provenance, hlc, updated_at) VALUES (?, 'person-lkadult', 't', '{\"kind\":\"none\",\"base_branch\":\"main\",\"work_branch\":\"c\"}', 'cenv-localxx', 'ask', '{\"entries\":[]}', 'idle', '[]', 'standard', '{\"policy\":\"none\",\"hosts\":[]}', '{\"input_tokens\":0,\"output_tokens\":0}', '{\"files\":0,\"additions\":0,\"deletions\":0}', ?, ?, 'x', '1:0:t', ?)").run(`csess-${id}`, now, now, now);
  sqlite.query("INSERT INTO conversations (id, person_id, surface, placement, mode, coding_session_id, title, status, source, hlc, created_at, updated_at) VALUES (?, 'person-lkadult', ?, 'chat', 'chat', ?, ?, 'open', 'hub', '1:0:t', ?, ?)").run(id, over.surface ?? "chat", over.code ? `csess-${id}` : null, id, now, now);
  over.turns.forEach((t, i) => {
    const turnId = `turn-${id}-${i}`;
    sqlite.query("INSERT INTO conversation_turns (id, person_id, surface, conversation_id, user_text, reply_text, source, safety_action, created_at, hlc, judge_status, status, branch_chosen, media, audio, plugin_id, blocks) VALUES (?, 'person-lkadult', ?, ?, ?, 'ok', 'model', 'allow', ?, '1:0:t', 'done', 'done', 1, ?, ?, ?, ?)")
      .run(turnId, over.surface ?? "chat", id, t.text ?? "hello", new Date(Date.parse(now) + i * 1000).toISOString(), t.media ? JSON.stringify(t.media) : null, t.audio ? JSON.stringify(t.audio) : null, t.plugin ?? null, t.blocks ? JSON.stringify(t.blocks) : null);
  });
  if (over.music) sqlite.query("INSERT INTO music_jobs (id, person_id, conversation_id, turn_id, task, request, state, progress, created_at, updated_at, hlc) VALUES (?, 'person-lkadult', ?, ?, 'song', '{}', 'done', 1, ?, ?, '1:0:t')").run(`mj-${id}`, id, `turn-${id}-${over.turns.length - 1}`, now, now);
}
const kinds = (actor: PersonRow) => Object.fromEntries((listConversationPage(actor, undefined, undefined, {}).items as unknown as { id: string; last_kind?: string }[]).map((r) => [r.id, r.last_kind]));

describe("last_kind on the chat list", () => {
  test("each kind is read from the newest turn's own parts; an older picture does not make a later plain turn a picture", () => {
    const a = adult();
    chat("c-plain", { turns: [{}] });
    chat("c-code", { code: true, turns: [{}] });
    chat("c-picture", { turns: [{ media: { kind: "image", url: "/chat-art/music.webp", source: "companion" } }] });
    chat("c-song", { turns: [{ text: "a song" }], music: true });
    chat("c-voice", { turns: [{ audio: [{ id: "a1", name: "note.m4a", media_type: "audio/mp4" }] }] });
    chat("c-spoken", { surface: "pod", turns: [{}] });
    chat("c-video", { turns: [{ plugin: "film" }] });
    chat("c-later-plain", { turns: [{ media: { kind: "image", url: "/chat-art/music.webp", source: "companion" } }, { text: "thanks" }] });
    expect(kinds(a)).toEqual({ "c-plain": "chat", "c-code": "code", "c-picture": "picture", "c-song": "song", "c-voice": "voice", "c-spoken": "voice", "c-video": "video", "c-later-plain": "chat" });
  });
  test("the Code filter's rows keep their old keys: no last_kind there", () => {
    const a = adult(); chat("c-code2", { code: true, turns: [{}] });
    const rows = listConversationPage(a, undefined, undefined, { kind: "workspace" }).items as unknown as Record<string, unknown>[];
    for (const r of rows) expect("last_kind" in r).toBe(false);
  });
});
