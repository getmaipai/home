// A fetch-only Stack stand-in. No music service, audio encoder or model is started.
import { __setMusicFetchForTests, type MusicBody, type StackMusicJob } from "@/lib/music/stack";
import { __setMusicStatusForTests, __setSoundStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { __resetWordTimingForTests, __setAlignPollMsForTests } from "@/lib/music/timedWords";
import { __resetMusicJobsForTests, __setMusicPollMsForTests } from "@/lib/music/jobs";
import { resolveOrCreateConversation, logTurn } from "@/lib/conversationHistory";
import { newConversationTurnId } from "@/lib/id";
import type { PersonRow } from "@/types";
import type { TurnState } from "@/lib/turnMachine/contract";
export const LYRICS = "[Verse]\nMorning light\nWarm and bright\n[Chorus]\nPancakes rise\nUnder sunny skies\n[Verse 2]\nCoffee flows\n[Chorus]\nPancakes rise\nUnder sunny skies";
export const LRC = "[00:01.00]Morning light\n[00:05.00]Warm and bright\n[00:20.00]Pancakes rise\n[00:25.00]Under sunny skies\n[00:40.00]Coffee flows\n[00:45.00]Pancakes rise\n[00:50.00]Under sunny skies";
export function testM4a(): Uint8Array {
  const bytes = new Uint8Array(4096); bytes.set([0, 0, 0, 28, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]); return bytes;
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
export function installFakeMusicStack() {
  const fake = {
    submitted: [] as MusicBody[], deleted: [] as string[], polls: new Map<string, number>(), pollsToFinish: 2, replay: false,
    fail: null as { code: string; error: string } | null,
    refuse: null as { status: number; code: string; error: string } | null,
    lrc: LRC as string | ((seconds: number) => string), transcript: undefined as string | ((index: number) => string | undefined) | undefined,
    immediate: false, queued: false, model: "ace-step-1-5-turbo" as string | undefined, beforeSubmit: undefined as (() => Promise<void>) | undefined,
    stems: false,
    /** The generic make door: every `POST /stack/v1/jobs/make` body, and the jobs catalog audiences asked. `made` is only stems today. */
    made: [] as Array<Record<string, unknown>>, catalogAudiences: [] as string[], makeRefusal: null as { status: number; body: unknown } | null,
    /** Bodies sent to the stems route itself (a person's own audio file). */
    stemsRouteBodies: [] as Array<Record<string, unknown>>,
    /** MP-07: the Stack's sound-effects role. `status` null answers 404 (an older Stack), so make_sound falls back to ACE-Step; `fail` makes the job fail with that code. */
    sound: { status: null as unknown, submitted: [] as Array<{ prompt: string; seconds: number; seed?: number; steps?: number; timeout_ms: number }>, deleted: [] as string[], polls: 0, fail: null as string | null },
    voiceConvert: { fail: false, submitted: [] as Array<{ source: string; reference: string; pitch_shift: number; auto_shift: boolean }>, polls: 0, deleted: 0 },
    stemDeleted: 0,
    stemFiles: new Map<string, Uint8Array>(),
    allStems: false,
    /** MUSIC-GEN-20b: the Stack's `align` task. `installed` false answers 503 not_installed; `mode` "async" answers 202 and finishes on the second poll; `reply` builds the data from the sent lyrics. */
    align: { installed: true, mode: "sync" as "sync" | "async" | "fail", submitted: [] as { lyrics: string; origin?: string; bytes: number }[], deleted: 0,
      reply: ((lyrics: string) => { const lines = lyrics.split("\n"); const words: { t: number; end: number; text: string }[] = []; const line_starts: number[] = [];
        lines.forEach((line, i) => { line_starts.push(words.length); line.split(/\s+/).forEach((text, k) => words.push({ t: 1 + i * 5 + k * 0.5, end: 1 + i * 5 + k * 0.5 + 0.4, text })); });
        return { words, aligned_words: words.length, total_words: words.length, line_starts }; }) as (lyrics: string) => unknown, polls: 0 },
    restore() { __setSoundStatusForTests(undefined); __resetWordTimingForTests(); __setAlignPollMsForTests(null); __setMusicFetchForTests(null); __setMusicStatusForTests(undefined); __setMusicPollMsForTests(null); __resetMusicJobsForTests(); },
  };
  __resetMusicJobsForTests(); __resetWordTimingForTests(); __setAlignPollMsForTests(2); __setMusicPollMsForTests(2); __setMusicStatusForTests(readyMusicStatusForTests());
  __setMusicFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
    const method = init?.method ?? "GET";
    if (path === "/stack/v1/music") return json(readyMusicStatusForTests());
    if (path === "/stack/v1/sound") return fake.sound.status ? json({ sound: fake.sound.status }) : json({ code: "unknown_route" }, 404);
    if (path === "/v1/audio/sound" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { prompt: string; seconds: number; seed?: number; steps?: number; timeout_ms: number };
      fake.sound.submitted.push(body); fake.sound.polls = 0;
      return json({ created: 1, job: `sjob-${fake.sound.submitted.length}`, data: [] }, 202);
    }
    const soundMatch = /^\/v1\/audio\/sound\/([^/]+)(\/file)?$/.exec(path);
    if (soundMatch) {
      const id = soundMatch[1]!;
      if (method === "DELETE") { fake.sound.deleted.push(id); return json({ job: id, state: "deleted" }); }
      if (soundMatch[2]) return new Response(testM4a(), { headers: { "content-type": "audio/mp4" } });
      fake.sound.polls++;
      if (fake.sound.fail) return json({ job: id, state: "failed", code: fake.sound.fail });
      const sent = fake.sound.submitted[Number(id.split("-")[1]) - 1]!;
      return json(fake.sound.polls >= 2 ? { job: id, state: "done", data: [{ url: `/v1/audio/sound/${id}/file`, content_type: "audio/mp4", duration_s: sent.seconds, seed: sent.seed ?? 4242, model: "stable-audio-3-small-sfx", ms: 1000, bytes: 4096, licence: "Stability AI Community License; Gemma Terms of Use (T5Gemma text encoder)" }] }
        : { job: id, state: "running", stage: "sound", stage_label: "Making the sound", progress_fraction: 0.4, eta_seconds: 5 });
    }
    if (path === "/stack/v1/jobs/catalog") {
      const audience = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).searchParams.get("audience") ?? "";
      fake.catalogAudiences.push(audience);
      return json({ audience, jobs: [{ job: "stems", available: fake.stems, part: fake.stems ? { id: "splitter", label: "Song splitter" } : null }] });
    }
    if (path === "/stack/v1/jobs/make" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      fake.made.push(body);
      if (fake.makeRefusal) return json(fake.makeRefusal.body, fake.makeRefusal.status);
      fake.stems = true; fake.polls.set("stems-job", 0);
      return json({ id: "stems-job", job: "stems", state: "running", percent: 0, status: "Splitting your song", files: [], poster: null, stems: [], made_with: null }, 202);
    }
    if (path === "/stack/v1/voice-convert") return json({ voice_convert: { available: true, state: fake.voiceConvert.fail ? "not-installed" : "idle", ready: !fake.voiceConvert.fail } });
    if (path === "/v1/audio/voice-convert" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { source: string; reference: string; pitch_shift: number; auto_shift: boolean };
      fake.voiceConvert.submitted.push(body); fake.voiceConvert.polls = 0;
      return fake.voiceConvert.fail ? json({ error: "unavailable", code: "not_installed" }, 503) : json({ job: "voice-job", data: null }, 202);
    }
    if (path === "/v1/audio/voice-convert/voice-job") {
      if (method === "DELETE") { fake.voiceConvert.deleted++; return json({ job: "voice-job", state: "deleted" }); }
      fake.voiceConvert.polls++;
      return fake.voiceConvert.fail ? json({ job: "voice-job", state: "failed", code: "failed" }) : json(fake.voiceConvert.polls > 1 ? { job: "voice-job", state: "done", data: { url: "/v1/audio/voice-convert/voice-job/file", content_type: "audio/mp4", bytes: 12, sha256: "0".repeat(64) } } : { job: "voice-job", state: "running", stage: "converting", progress_fraction: 0.5 });
    }
    if (path === "/v1/audio/voice-convert/voice-job/file") return new Response(testM4a(), { headers: { "content-type": "audio/mp4" } });
    if (path === "/v1/audio/stems" && method === "POST") { fake.stemsRouteBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>); fake.stems = true; fake.polls.set("stems-job", 0); return json({ job: "stems-job" }, 202); }
    if (path.startsWith("/v1/audio/stems/") && path.endsWith(".m4a")) return new Response(fake.stemFiles.get(path.split("/").at(-1)!) ?? testM4a(), { headers: { "content-type": "audio/mp4" } });
    if (path === "/v1/audio/stems/stems-job") {
      if (method === "DELETE") { fake.stemDeleted++; return json({ job: "stems-job", state: "deleted" }); }
      const polls = (fake.polls.get("stems-job") ?? 0) + 1; fake.polls.set("stems-job", polls);
      return json(polls >= fake.pollsToFinish ? { state: "done", data: (fake.allStems ? ["vocals", "drums", "bass", "other"] : ["vocals", "drums"]).map((stem) => ({ url: `/v1/audio/stems/${stem}.m4a`, stem })) } : { state: "running", stage: "splitting", progress_fraction: 0.5, eta_seconds: 3 });
    }
    if (path === "/v1/audio/align" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { source: string; lyrics: string; origin?: string };
      if (!fake.align.installed) return json({ error: "Install the lyric timing model.", code: "not_installed" }, 503);
      fake.align.submitted.push({ lyrics: body.lyrics, origin: body.origin, bytes: Buffer.from(body.source, "base64").length }); fake.align.polls = 0;
      return fake.align.mode === "async" || fake.align.mode === "fail" ? json({ created: 1, job: "align-job", data: null }, 202) : json({ created: 1, job: "align-job", data: fake.align.reply(body.lyrics) });
    }
    if (path === "/v1/audio/align/align-job") {
      if (method === "DELETE") { fake.align.deleted++; return json({ job: "align-job", state: "deleted" }); }
      fake.align.polls++;
      if (fake.align.mode === "fail") return json({ job: "align-job", state: "failed", code: "failed", data: null });
      return json({ job: "align-job", state: fake.align.polls >= 2 ? "done" : "running", data: fake.align.polls >= 2 ? fake.align.reply(fake.align.submitted.at(-1)!.lyrics) : null });
    }
    if (path === "/v1/audio/music" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as MusicBody;
      fake.submitted.push(body); const id = `mjob-${fake.submitted.length}`; fake.polls.set(id, 0);
      await fake.beforeSubmit?.();
      if (fake.refuse) return json(fake.refuse, fake.refuse.status);
      return json({ job: id, ...(fake.immediate ? { data: [{ duration_s: body.duration_s, seed: body.seed ?? 77, lrc: typeof fake.lrc === "function" ? fake.lrc(body.duration_s!) : fake.lrc, model: body.task === "edit" ? "none" : fake.model }] } : {}) }, fake.immediate ? 200 : 202);
    }
    const match = /^\/v1\/audio\/music\/([^/]+)(\/file)?$/.exec(path);
    if (match) {
      const id = match[1]!;
      if (method === "DELETE") { fake.deleted.push(id); return json({ ok: true }); }
      if (match[2]) return new Response(testM4a(), { headers: { "content-type": "audio/mp4" } });
      const polls = (fake.polls.get(id) ?? 0) + 1; fake.polls.set(id, polls);
      if (fake.fail?.code === "no_memory") return json({ state: "cancelled", ...fake.fail });
      if (fake.fail) return json({ state: "failed", ...fake.fail });
      const body = fake.submitted[Number(id.split("-")[1]) - 1]!;
      // @ts-ignore the done branch carries extra fixture fields the StackMusicJob type does not list; the fake only needs to answer polls
      const result: StackMusicJob = fake.queued ? { state: "queued", stage: "queued", progress_fraction: 0, eta_seconds: 15, position: 2 } : polls >= fake.pollsToFinish
        ? { state: "done", data: [{ duration_s: body.duration_s, seed: body.seed ?? 77, lrc: typeof fake.lrc === "function" ? fake.lrc(body.duration_s!) : fake.lrc, transcript: typeof fake.transcript === "function" ? fake.transcript(Number(id.split("-")[1]) - 1) : fake.transcript, ...(fake.replay ? { replay: { task: body.task, seed: body.seed ?? 77, engine: "base" as const, model: fake.model ?? "fake", duration_s: body.duration_s ?? null, steps: 8 } } : {}), bpm: body.bpm, key: body.key, model: body.task === "edit" ? "none" : fake.model }] }
        : { state: polls === 1 ? "queued" : "running", stage: "planning", stage_label: "Planning", progress_fraction: 0.25, eta_seconds: 15, position: 2 };
      return json(result);
    }
    return json({ code: "unknown_route" }, 404);
  }) as typeof fetch);
  return fake;
}
export function musicState(actor: PersonRow, temporary = false, conversationId?: string): TurnState {
  const conv = resolveOrCreateConversation(actor, "chat", conversationId, { temporary });
  if (!conv.ok) throw new Error("no conversation");
  const turnId = newConversationTurnId();
  if (!temporary) logTurn(actor, "chat", "make a folk song", { reply: { text: "On its way." }, source: "plugin", plugin_id: "generate_music", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conv.value.id, turn_id: turnId });
  return { actor, surface: "chat", turnId, conversationId: conv.value.id, temporary, planBasis: { surfaceClass: "written" }, context: [], utterance: "make a folk song", musicAllowed: true, musicEditAllowed: true, crisis: false } as unknown as TurnState;
}
export async function waitForMusic(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error("music job did not settle"); await new Promise((r) => setTimeout(r, 5)); }
}
