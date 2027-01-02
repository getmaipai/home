#!/usr/bin/env bun
/**
 * Spoken replay: acts as a robot on /api/voice/duplex of a PRIVATE dev hub and says real audio (a person's voice mixed over
 * continuous TV talk) through the real speech-to-text, gates and judge. Bench lane only, never the gate.
 *
 * Why: on 2027-01-02 every fix to "the robot did not answer me" passed its tests, which feed typed words, and failed for the
 * owner with a TV on. Each scenario here is one of those failures; a fix counts when this passes.
 *
 * Run through scripts/robot-spoken-replay.sh. Needs macOS `say`. Prints one PASS or FAIL line per scenario.
 */
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export {};

const RATE = 16_000;
const FRAME = 320; // samples in 20 ms
const FRONT = Math.PI / 2; // the direction message for "straight ahead"; the TV and the person are both there
// How loud the TV is against the person, in dB (person = 0). `--tv-db -40` is a quiet room: the harness itself must pass there.
const TV_DB = Number(process.argv.includes("--tv-db") ? process.argv[process.argv.indexOf("--tv-db") + 1] : -7);
const TV_GAIN = 10 ** (TV_DB / 20);
const CLIP_S = Number(process.argv.includes("--clip-s") ? process.argv[process.argv.indexOf("--clip-s") + 1] : 4);
const FOLLOW_UP_GAP_S = Number(process.argv.includes("--follow-up-after") ? process.argv[process.argv.indexOf("--follow-up-after") + 1] : 6);
const TV_TEXT = [
  "Tonight on the evening report, officials say the new bridge will open two weeks ahead of schedule, and drivers can expect lighter traffic downtown.",
  "In sports, the home team held on for a narrow win after a late rally, and the coach says the season is far from over.",
  "Stay with us, the weather is next, and it looks like rain by the weekend across most of the valley.",
  "Later in the program, a look at the harvest festival, where thousands gathered for music, food and the annual parade through the old town.",
  "And in business news, the market closed higher for the third day, led by gains in shipping and farm equipment makers.",
].join(" ");

const opt = (name: string, fallback = ""): string => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? fallback : fallback; };
const base = opt("--base"); const human = opt("--cookie"); const hubDb = opt("--hub-db"); const only = opt("--only");
if (!base || !human || !hubDb) { console.error("Pass --base <private hub API URL>, --cookie <session cookie> and --hub-db <path to the private hub.db>, or run scripts/robot-spoken-replay.sh."); process.exit(2); }
if (/:(3000|8787|9780|8780|8770)$/.test(base)) { console.error(`Refusing a live or shared port (${base}). Use the private dev hub.`); process.exit(2); }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const work = mkdtempSync(join(tmpdir(), "robot-spoken-replay-"));

/** A line spoken by the Mac's own voice, as 16 kHz mono samples. */
function speak(text: string, voice: string, name: string): Int16Array {
  const path = join(work, `${name}.wav`);
  const made = Bun.spawnSync(["say", "-v", voice, "--file-format=WAVE", "--data-format=LEI16@16000", "-o", path, text]);
  if (made.exitCode !== 0) { console.error(`say could not make "${name}" (${made.stderr.toString().trim()}). This bench needs macOS say with the ${voice} voice.`); process.exit(2); }
  const file = readFileSync(path);
  const data = file.indexOf("data");
  const bytes = file.subarray(data + 8);
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2)).slice();
}

async function api(method: string, path: string, body?: unknown, cookie = human): Promise<{ status: number; json: any; headers: Headers }> {
  const res = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  let json: any = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, json, headers: res.headers };
}
async function setting(scope: string, key: string, value: unknown): Promise<void> {
  const res = await api("PUT", "/api/settings", { scope, key, value });
  if (res.status >= 300) console.error(`setting ${key} was not saved (${res.status} ${JSON.stringify(res.json)}); the run goes on with its default.`);
}

/** Pair a robot named Reachy on the dev hub, mark the TV straight ahead, and return its session cookie. */
async function pairRobot(): Promise<{ cookie: string; id: string }> {
  const listed = async (): Promise<any[]> => { const r = await api("GET", "/api/devices/robots"); return Array.isArray(r.json) ? r.json : r.json?.robots ?? r.json?.devices ?? []; };
  const before = new Set((await listed()).map((r) => r.id)); // an earlier run on this data folder left its own robot
  const code = await api("POST", "/api/auth/quick-connect/code", { label: "Reachy", kind: "robot", capabilities: ["mic", "speaker", "screen", "camera"] }, "");
  if (!code.json?.code) throw new Error(`the hub gave no pairing code (${code.status} ${JSON.stringify(code.json)})`);
  const approved = await api("POST", "/api/auth/quick-connect/approve", { code: code.json.code });
  if (approved.status >= 300) throw new Error(`the pairing was not approved (${approved.status} ${JSON.stringify(approved.json)})`);
  const poll = await api("GET", `/api/auth/quick-connect/poll?poll_token=${encodeURIComponent(code.json.poll_token)}`, undefined, "");
  if (!poll.json?.device_token) throw new Error(`the hub gave no device token (${poll.status} ${JSON.stringify(poll.json)})`);
  const mine = (await listed()).find((r) => !before.has(r.id));
  if (!mine?.id) throw new Error("the new robot is not in the hub's robot list");
  const db = new Database(hubDb);
  db.exec("PRAGMA busy_timeout=10000");
  // A robot that still has its maker's login is refused a session; the dev hub's own robot has none.
  db.query("UPDATE devices SET capabilities=? WHERE id=?").run(JSON.stringify(["no_vendor_login", "mic", "speaker", "screen", "camera"]), mine.id);
  // The television is straight ahead, where the person also sits. No API writes this, so it is seeded before the first read.
  const columns = (db.query("PRAGMA table_info(settings_values)").all() as Array<{ name: string }>).map((c) => c.name);
  const row: Record<string, unknown> = { scope: `device:${mine.id}`, key: "robot.tv.ignored_directions", value: JSON.stringify({ directions: [FRONT], tolerance_rad: 0.3 }), set_by: null, hlc: "20270102T00000000000Z-replay", source: "user", updated_at: new Date().toISOString() };
  const used = Object.keys(row).filter((name) => columns.includes(name));
  db.query(`INSERT OR REPLACE INTO settings_values (${used.join(",")}) VALUES (${used.map(() => "?").join(",")})`).run(...(used.map((name) => row[name]) as never[]));
  db.close();
  const redeemed = await api("POST", "/api/auth/devices/redeem", { token: poll.json.device_token }, "");
  const cookie = (redeemed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  if (!cookie.startsWith("session=")) throw new Error(`the robot could not sign in (${redeemed.status} ${JSON.stringify(redeemed.json)})`);
  return { cookie, id: mine.id };
}

interface Heard { answers: number; userLines: string[]; said: string[]; traces: string[]; floors: string[]; cues: string[] }

/** One robot session: a TV that never stops, a person who speaks when told, and a speaker that "plays" what Home sends. */
class RobotSession {
  heard: Heard = { answers: 0, userLines: [], said: [], traces: [], floors: [], cues: [] };
  private ws!: WebSocket;
  private tvAt = 0;
  private overlay: Int16Array | null = null;
  private overlayAt = 0;
  private running = true;
  private playing = new Map<number, { bytes: number; started: number; allSent: boolean }>();
  private generation = 0;
  lastAnswerEndsAt = 0;
  lastClip = new Int16Array(0);
  lineAt: number[] = []; // when each of the hub's lines arrived
  wokeAt = 0;
  constructor(private cookie: string, private tv: Int16Array) {}

  async open(hello: Record<string, unknown>): Promise<void> {
    this.ws = new WebSocket(`${base.replace(/^http/, "ws")}/api/voice/duplex`, { headers: { cookie: this.cookie } } as never);
    this.ws.binaryType = "arraybuffer";
    await new Promise<void>((resolve, reject) => { this.ws.onopen = () => resolve(); this.ws.onerror = () => reject(new Error("the robot's socket did not open; the hub refused the robot's sign-in")); });
    this.ws.onmessage = (event) => this.onMessage(event.data);
    this.send({ type: "hello", capabilities: ["playout_buffer", "go_on_cue"], ...hello });
    void this.speaker();
  }
  send(message: unknown): void { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message)); }

  private onMessage(data: unknown): void {
    if (typeof data !== "string") { const g = this.playing.get(this.generation); if (g) g.bytes += (data as ArrayBuffer).byteLength; return; }
    let m: any; try { m = JSON.parse(data); } catch { return; }
    if (m.type === "audio") { this.heard.answers += 1; this.generation = m.generation ?? this.generation + 1; this.playing.set(this.generation, { bytes: 0, started: Date.now(), allSent: false }); }
    else if (m.type === "transcript" && m.role === "user") { this.heard.userLines.push(String(m.text ?? "")); this.lineAt.push(Date.now()); }
    else if (m.type === "transcript" && m.role === "assistant" && m.text) this.heard.said.push(String(m.text));
    else if (m.type === "trace" && m.on && m.id && !this.heard.traces.includes(m.id)) this.heard.traces.push(m.id);
    else if (m.type === "floor") this.heard.floors.push(m.open ? `open ${m.seconds}` : `closed ${m.reason}`);
    else if (m.type === "cue") this.heard.cues.push(String(m.cue));
    else if (m.type === "state" && m.value === "listening") { const g = this.playing.get(this.generation); if (g) g.allSent = true; } // the hub has sent the whole reply
    else if (m.type === "flush") this.playing.delete(this.generation);
  }
  /** Report playback as a robot does: progress ten times a second, in real time, then the total. */
  private async speaker(): Promise<void> {
    while (this.running) {
      await sleep(100);
      for (const [generation, g] of this.playing) {
        const totalMs = g.bytes / 32; const playedMs = Math.min(totalMs, Date.now() - g.started);
        this.send({ type: "played", generation, ms: Math.round(playedMs) });
        // Only a reply the hub has finished sending can be finished playing.
        if (g.allSent && playedMs >= totalMs) { this.playing.delete(generation); this.lastAnswerEndsAt = Date.now(); }
      }
    }
  }
  get answerPlaying(): boolean { return this.playing.size > 0; }

  /** The next 20 ms of the room: the TV, plus the person while they speak. */
  private frame(withTv: boolean): Int16Array {
    const out = new Int16Array(FRAME);
    for (let i = 0; i < FRAME; i += 1) {
      let v = withTv ? this.tv[(this.tvAt + i) % this.tv.length]! * TV_GAIN : 0;
      if (this.overlay && this.overlayAt + i < this.overlay.length) v += this.overlay[this.overlayAt + i]!;
      out[i] = Math.max(-32768, Math.min(32767, Math.round(v)));
    }
    this.tvAt += FRAME;
    if (this.overlay) { this.overlayAt += FRAME; if (this.overlayAt >= this.overlay.length) this.overlay = null; }
    return out;
  }
  /** A kept clip: the last `ms` of the room, sent at once as the robot does for a quiet wake. */
  clip(ms: number, person: Int16Array | null, personAtMs: number, soft: boolean): void {
    if (person) { this.overlay = new Int16Array(person.length + Math.round((personAtMs * RATE) / 1000)); this.overlay.set(person, Math.round((personAtMs * RATE) / 1000)); this.overlayAt = 0; }
    this.evidence();
    this.send({ type: "overheard", started_ms_ago: ms, ended_ms_ago: 0, ...(soft ? { woke: "soft_word" } : {}) });
    const kept: Int16Array[] = [];
    for (let sent = 0; sent < (ms * RATE) / 1000; sent += FRAME) { const f = this.frame(true); kept.push(f); this.ws.send(f.buffer as ArrayBuffer); }
    this.lastClip = new Int16Array(kept.length * FRAME);
    kept.forEach((f, i) => this.lastClip.set(f, i * FRAME));
  }
  say(person: Int16Array): void { this.overlay = person; this.overlayAt = 0; }
  get speaking(): boolean { return this.overlay !== null; }
  private evidence(): void {
    this.send({ type: "direction", rad: FRONT });
    this.send({ type: "evidence", source: { v: 2, t_ns: Date.now() * 1_000_000, speech: true, voice_bearing_deg: 0, align_ms: 50, head_yaw_deg: 0, looked: true, faces: [] } });
  }
  /** Run the room in real time for `ms`, or until `until` says stop. */
  async live(ms: number, withTv = true, until?: () => boolean): Promise<void> {
    const started = Date.now(); let n = 0;
    while (Date.now() - started < ms && !(until?.())) {
      if (n % 10 === 0) this.evidence();
      const frame = this.frame(withTv);
      this.ws.send((this.answerPlaying ? new Int16Array(FRAME) : frame).buffer as ArrayBuffer); // a robot sends silence while it speaks
      n += 1;
      const ahead = started + n * 20 - Date.now();
      if (ahead > 0) await sleep(ahead);
    }
  }
  close(): void { this.running = false; try { this.ws.close(); } catch { /* already closed */ } }
}

async function reasons(ids: string[]): Promise<string> {
  await sleep(700);
  const res = await api("GET", "/api/admin/robot-turns");
  const traces: any[] = res.json?.traces ?? [];
  return ids.map((id) => {
    const t = traces.find((x) => x.id === id);
    const stages: any[] = t?.stages ?? [];
    return `${id}: ${stages.filter((s) => s.reason || ["addressed", "not_addressed", "dropped", "reply_started", "not_heard"].includes(s.stage)).map((s) => (s.reason ? `${s.stage}(${s.reason})` : s.stage)).join(" ")}`;
  }).join("\n      ");
}

/** The hub wrote down the person's words (not only the TV's) and answered in this session. */
const heardPerson = (s: RobotSession, words: RegExp): boolean => s.heard.userLines.some((line) => words.test(line));
const verdict = (s: RobotSession, answered: boolean, words: RegExp, what: string): { pass: boolean; detail: string } => {
  const person = heardPerson(s, words);
  return { pass: answered && person, detail: !answered ? `${what}: no answer` : person ? `${what}: answered, and the hub heard the person's words` : `${what}: the hub answered, but its transcript holds only TV talk, not the person's words` };
};
/** Keeps the room going until the hub has written the person's words down and said `answer` back, or `ms` passes. */
async function answeredWith(s: RobotSession, words: RegExp, answer: RegExp, ms: number): Promise<{ pass: boolean; detail: string }> {
  const already = s.heard.said.length;
  const done = (): boolean => heardPerson(s, words) && s.heard.said.slice(already).some((t) => answer.test(t));
  await s.live(ms, true, done);
  const person = heardPerson(s, words);
  return { pass: done(), detail: done() ? "the hub heard the person's words and answered them" : person ? `the hub heard the person's words but did not answer them within ${ms / 1000} s` : "the person's words are not in the hub's transcript" };
}
/** What the hub's own speech-to-text writes for these samples, decoded alone (bench only: the hub logs no words). */
async function decode(samples: Int16Array): Promise<string> {
  const wav = new Uint8Array(44 + samples.length * 2); const v = new DataView(wav.buffer);
  const put = (at: number, text: string) => { for (let i = 0; i < text.length; i += 1) wav[at + i] = text.charCodeAt(i); };
  put(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); put(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); put(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) v.setInt16(44 + i * 2, samples[i]!, true);
  try {
    const res = await fetch(`${base}/api/stt/transcribe`, { method: "POST", headers: { "content-type": "audio/wav", cookie: human }, body: wav });
    const json: any = await res.json().catch(() => null);
    return res.ok ? String(json?.text ?? "") : `(not decoded: ${res.status} ${JSON.stringify(json)})`;
  } catch (error) { return `(not decoded: ${String(error)})`; }
}
interface Result { name: string; pass: boolean; detail: string }
const results: Result[] = [];
async function scenario(name: string, run: () => Promise<{ pass: boolean; detail: string; session: RobotSession }>): Promise<void> {
  if (only && !name.startsWith(only)) return;
  try {
    const { pass, detail, session } = await run();
    const why = await reasons(session.heard.traces);
    session.close();
    results.push({ name, pass, detail });
    console.log(`${pass ? "PASS" : "FAIL"}  ${name}: ${detail}\n      heard: ${JSON.stringify(session.heard.userLines)} \n      said: ${JSON.stringify(session.heard.said.map((t) => t.slice(0, 160)))}\n      floor: ${JSON.stringify(session.heard.floors)} cues: ${JSON.stringify(session.heard.cues)}\n      ${why}`);
  } catch (error) {
    results.push({ name, pass: false, detail: String(error) });
    console.log(`FAIL  ${name}: the scenario could not run (${error instanceof Error ? error.message : String(error)})`);
  }
  await sleep(3000); // let the hub finish the turn before the next robot session
}

const level = (x: Int16Array): number => { let sum = 0, n = 0; for (const v of x) if (Math.abs(v) > 200) { sum += v * v; n += 1; } return Math.sqrt(sum / Math.max(1, n)); };
const rawTv = speak(`${TV_TEXT} ${TV_TEXT}`, "Samantha", "tv");
const bareName = speak("Reachy, what are we watching?", "Daniel", "bare-name");
const wakePhrase = speak("Hey Reachy, what is two plus two?", "Daniel", "wake-phrase");
const followUp = speak("And what is three plus three?", "Daniel", "follow-up");
const wakeOnly = speak("Hey Reachy.", "Daniel", "wake-only");
const request = speak("What is two plus two?", "Daniel", "request");

// The two voices are brought to the same loudness first, so --tv-db is the real gap at the microphone.
const match = level(bareName) / level(rawTv);
const tv = rawTv.map((v) => Math.max(-32768, Math.min(32767, Math.round(v * match))));
console.log(`TV talk is ${TV_DB} dB against the person (person level ${Math.round(level(bareName))}, TV ${Math.round(level(tv) * TV_GAIN)})`);
await setting("household", "diagnostics.turn_trace", true);
await setting("household", "robot.tv.learn_directions", false);
const robot = await pairRobot();
await setting(`device:${robot.id}`, "robot.addressed_self_tune", false);
console.log(`robot paired on the private hub (${base}); the television is straight ahead and no face is ever seen`);

await scenario("1 asleep, TV on, bare name: 'Reachy, what are we watching?'", async () => {
  const s = new RobotSession(robot.cookie, tv);
  await s.open({ woke: "soft_word" });
  const clipMs = CLIP_S * 1000; // the robot keeps the last robot.overheard.window_seconds; the voice ends about 0.5 s before the clip does
  const voiceAtMs = Math.max(0, clipMs - 500 - Math.round((bareName.length * 1000) / RATE));
  s.clip(clipMs, bareName, voiceAtMs, true);
  const clip = s.lastClip;
  const decoded = Promise.all([decode(clip), decode(clip.subarray(Math.round((voiceAtMs * RATE) / 1000)))]); // while the room goes on
  await s.live(14_000, true, () => s.heard.answers > 0);
  const [whole, fromVoice] = await decoded;
  console.log(`      the kept clip decoded alone, whole: ${JSON.stringify(whole)}\n      from the voice's start (${voiceAtMs} ms): ${JSON.stringify(fromVoice)}`);
  return { ...verdict(s, s.heard.answers > 0, /watching/i, "bare name"), session: s };
});

await scenario("2 quiet wake open, TV on, 'Hey Reachy' heard by the robot's detector, then the request", async () => {
  const s = new RobotSession(robot.cookie, tv);
  await s.open({ woke: "soft_word" });
  s.clip(2000, null, 0, true); // the burst that opened the quiet wake was only the TV
  s.say(wakeOnly);
  await s.live(1300);
  s.send({ type: "woke", woke: "wake_word", wake_rad: FRONT }); // the robot's own detector fired
  s.wokeAt = Date.now();
  await s.live(400);
  s.say(request);
  const asked = /two plus two|2 ?\+ ?2|2 plus 2/i;
  const result = await answeredWith(s, asked, /four|4/i, 40_000);
  const after = s.lineAt.findIndex((at) => at >= s.wokeAt);
  console.log(`      first line after the wake message: ${after < 0 ? "none" : `${s.lineAt[after]! - s.wokeAt} ms later, ${JSON.stringify(s.heard.userLines[after])}`}`);
  return { ...result, session: s };
});

const followUpScenario = (gapS: number) => async () => {
  const s = new RobotSession(robot.cookie, tv);
  await s.open({ woke: "wake_word", wake_rad: FRONT });
  s.say(wakePhrase);
  const first = await answeredWith(s, /two plus two|2 ?\+ ?2|2 plus 2/i, /four|4/i, 40_000);
  if (!first.pass) return { pass: false, detail: `the wake phrase and its request: ${first.detail}`, session: s };
  await s.live(40_000, true, () => !s.answerPlaying && s.lastAnswerEndsAt > 0); // the robot says its answer
  const lines = s.heard.said.length;
  await s.live(gapS * 1000); // TV talk after the answer; the floor lasts 12 s after it
  const tvAnswers = s.heard.said.length - lines;
  s.say(followUp);
  const second = await answeredWith(s, /three plus three|3 ?\+ ?3|3 plus 3/i, /six|6/i, 40_000);
  return { pass: second.pass && tvAnswers === 0, detail: `the follow-up ${gapS} s after the answer: ${second.detail}; TV lines answered in between: ${tvAnswers}`, session: s };
};
await scenario("3 wake phrase answered, then a follow-up with no name inside the floor, TV talking in between", followUpScenario(FOLLOW_UP_GAP_S));
await scenario("5 the same, with the follow-up begun 10 s after the answer (it ends after the floor's 12 s)", followUpScenario(10));

await sleep(15_000); // the floor of the last scenario has closed: this control is about a robot nobody woke
await scenario("4 control: TV talk only, robot asleep, no name and no wake", async () => {
  const s = new RobotSession(robot.cookie, tv);
  await s.open({ woke: "soft_word" });
  s.clip(3000, null, 0, true);
  await s.live(20_000);
  return { pass: s.heard.answers === 0, detail: s.heard.answers === 0 ? "never answered" : `answered the TV ${s.heard.answers} time(s)`, session: s };
});

const failed = results.filter((r) => !r.pass).length;
console.log(`\nspoken replay: ${results.length - failed} of ${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
