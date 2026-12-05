// Real-engine bench row for music: one short instrumental and one short sung song made through the Stack's music endpoint,
// timed from submit to a finished file. Run it on an idle engine window (the coordinator agrees the window first):
//   MUSIC_STACK_URL=http://127.0.0.1:8771 MUSIC_STACK_TOKEN=... bun scripts/bench/music-real-engine.ts
// Output: one JSON line per case on stdout (case, tier, seconds asked, seconds made, wall seconds, bytes). Lyrics are made-up
// text of this script; no commercial lyric and no artist name is ever sent.
const base = (process.env.MUSIC_STACK_URL ?? "").replace(/\/$/, "");
const token = process.env.MUSIC_STACK_TOKEN ?? "";
if (!base) { console.error("Set MUSIC_STACK_URL to the Stack address (for example http://127.0.0.1:8771)."); process.exit(2); }
const headers: Record<string, string> = { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) };

const CASES = [
  { name: "instrumental-30s", body: { task: "text2music", caption: "calm lo-fi piano, soft drums", instrumental: true, duration_s: 30, quality: "quick", seed: 7 } },
  { name: "sung-30s", body: { task: "text2music", caption: "gentle folk song, acoustic guitar", lyrics: "[Verse]\nMorning light on the kitchen floor\nPancakes waiting by the door\n[Chorus]\nSing it slow, sing it kind\nHome is the song in my mind", instrumental: false, duration_s: 30, quality: "quick", seed: 7 } },
] as const;

async function once(c: (typeof CASES)[number]): Promise<void> {
  const start = Date.now();
  const submitted = await fetch(`${base}/v1/audio/music`, { method: "POST", headers, body: JSON.stringify({ ...c.body, timeout_ms: 1 }) });
  if (!submitted.ok) throw new Error(`${c.name}: submit answered ${submitted.status}`);
  const { job, data: early } = await submitted.json() as { job: string; data?: Array<{ duration_s: number }> };
  let data = early;
  while (!data) {
    await Bun.sleep(2000);
    const polled = await (await fetch(`${base}/v1/audio/music/${job}`, { headers })).json() as { state: string; data?: Array<{ duration_s: number }>; code?: string };
    if (polled.state === "failed" || polled.state === "cancelled") throw new Error(`${c.name}: ${polled.state} ${polled.code ?? ""}`);
    if (polled.state === "done") data = polled.data;
    if (Date.now() - start > 25 * 60_000) throw new Error(`${c.name}: no result in 25 minutes`);
  }
  const file = await fetch(`${base}/v1/audio/music/${job}/file`, { headers });
  const bytes = (await file.arrayBuffer()).byteLength;
  await fetch(`${base}/v1/audio/music/${job}`, { method: "DELETE", headers }).catch(() => undefined);
  console.log(JSON.stringify({ case: c.name, tier: "standard", seconds_asked: c.body.duration_s, seconds_made: data?.[0]?.duration_s ?? null, wall_seconds: Math.round((Date.now() - start) / 1000), bytes }));
}

for (const c of CASES) await once(c);
