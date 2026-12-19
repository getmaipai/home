// A stand-in MaiPai Stack: a real HTTP server the hub is pointed at with engines.stack.url. It reports chat as ready and forwards chat
// completions to the spec's stub llama server, which records every request. Any other path is recorded and answered 404, so a new gate
// learns from `unknown()` which Stack calls its flow makes and adds a canned answer for each.
import { startStubLlmServer, type StubLlmServerHandle } from "@maipai/spec/llm/ts/stubServer.js";

export class FakeStack {
  readonly paths: string[] = [];
  private server: ReturnType<typeof Bun.serve>;
  private llm: StubLlmServerHandle;
  readonly url: string;
  /** What the speech-to-text stand-in hears next: set it before each utterance. */
  heard: { text: string; language: "en" | "es" | "pt" | "und"; confidence: number } = { text: "", language: "en", confidence: 0.9 };
  /** Every text-to-speech request: the text spoken and the voice asked for (empty means the default voice). */
  readonly spoken: Array<{ text: string; voice: string }> = [];
  /** How long each spoken reply lasts. */
  ttsSeconds = 0.3;
  /** Sound windows the classifier was asked about, and how many of them it called a bark. */
  windows = 0;
  readonly shares: Array<[number, number]> = [];
  barks = 0;
  alarms = 0;
  /** The pitch shares of every voice the Stack was asked to embed, in percent. */
  embedded: number[][] = [];
  /** Voice ids the stand-in says are installed. */
  voices: string[] = [];
  /** Whether the stand-in reports a vision role (a model that reads pictures). */
  vision = false;

  constructor(reply: (request?: any) => string | Promise<string> = () => "I can tell you about myself.", extra: (path: string, req: Request) => Response | undefined | Promise<Response | undefined> = () => undefined, toolCalls?: (request: any) => any[] | undefined) {
    this.llm = startStubLlmServer(0, { ...(toolCalls ? { scriptedToolCalls: toolCalls } : {}), scriptedChatReply: (request: any) => JSON.stringify(request?.messages ?? "").includes("Find flat images that appear inside it") ? '{"boxes":[]}' : reply(request) });
    const llm = this.llm;
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        this.paths.push(`${req.method} ${path}`);
        const made = await extra(path, req.clone() as Request);
        if (made) return made;
        if (path.endsWith("/audio/transcriptions")) {
          const h = this.heard;
          return Response.json({ text: h.text, detected_language: h.language, language_confidence: h.confidence });
        }
        if (path.endsWith("/audio/events")) {
          // The stand-in sound classifier: a window with a strong 1 kHz tone is a bark, anything else is nothing.
          const pcm = new Int16Array((await req.arrayBuffer()).slice(0));
          this.windows += 1;
          const share = toneShare(pcm, 16000, 1000);
          this.shares.push([pcm.length, Math.round(share * 100) / 100]);
          const barked = share > 0.5;
          if (barked) this.barks += 1;
          const alarm = !barked && toneShare(pcm, 16000, 2000) > 0.5;       // a strong 2 kHz tone is a smoke alarm
          if (alarm) this.alarms += 1;
          return Response.json({ events: barked ? [{ class: "dog_barking", score: 0.92 }] : alarm ? [{ class: "smoke_alarm", score: 0.95 }] : [] });
        }
        if (path.endsWith("/images/looks")) {
          // The stand-in Look: nothing in the picture is named, and the light is bright. (Faces are matched by the hub itself, not here.)
          await req.arrayBuffer();
          return Response.json({ objects: [], scene: { light: "bright", tags: [], colours: [] }, cost: { ms: 1, tier: "fast" } });
        }
        if (path.endsWith("/audio/speaker-embedding")) {
          // The stand-in voice model: a speaker is the pitch they talk at. Each of these pitches is one direction in an 8-number space.
          const form = await req.formData();
          const wav = new Uint8Array(await (form.get("file") as unknown as Blob).arrayBuffer());
          const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.byteLength - ((wav.byteLength - 44) % 2)));
          const pitches = [200, 300, 400, 500, 600, 700, 800, 900];
          const shares = pitches.map((hz) => toneShare(pcm, 16000, hz));
          this.embedded.push(shares.map((x) => Math.round(x * 100)));
          const embedding = Array.from({ length: 192 }, (_, i) => shares[i % shares.length]!);      // the real model gives 192 numbers; the pitch fills them in turn
          return Response.json({ model_id: "nemo-titanet-small-v1", dim: 192, embedding });
        }
        if (path.endsWith("/audio/speech")) {
          const form = await req.formData();
          this.spoken.push({ text: String(form.get("text") ?? ""), voice: String(form.get("voice_url") ?? "") });
          return new Response(silentWav(this.ttsSeconds), { headers: { "content-type": "audio/wav" } });
        }
        if (path.endsWith("/stack/v1/voices")) return Response.json({ voices: this.voices.map((id) => ({ id, name: id, description: id, language: id.includes("-es-") ? "es" : "en", country: "XX" })) });
        if (path.endsWith("/roles")) return Response.json({ roles: [{ id: "chat", label: "Chat", state: { state: "ready" } }, ...(this.vision ? [{ id: "vision", label: "Vision", state: { state: "ready" }, model: { imageInput: true } }] : [])] });
        if (path.endsWith("/embeddings")) return fetch(llm.url + "/v1/embeddings", { method: "POST", headers: req.headers, body: await req.text() });
        if (path.endsWith("/chat/completions")) return fetch(llm.url + "/v1/chat/completions", { method: "POST", headers: req.headers, body: await req.text() });
        return Response.json({ error: "the stand-in Stack has no answer for " + path }, { status: 404 });
      },
    });
    this.url = `http://127.0.0.1:${this.server.port}`;
  }

  /** Every request the model got, as the model's server saw it. */
  requests() { return this.llm.requests(); }
  unknown() { return this.paths.filter((p) => !/\/roles$|chat\/completions$|audio\/(speech|transcriptions)$|\/voices$/.test(p)); }
  async stop() { this.server.stop(true); await this.llm.stop(); }
}

/** A WAV of silence: 24 kHz, 16 bit, mono. */
export function silentWav(seconds: number): Uint8Array {
  const rate = 24000, samples = Math.round(rate * seconds), data = samples * 2;
  const out = new Uint8Array(44 + data), view = new DataView(out.buffer);
  const tag = (at: number, text: string) => [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  tag(0, "RIFF"); view.setUint32(4, 36 + data, true); tag(8, "WAVE"); tag(12, "fmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); tag(36, "data"); view.setUint32(40, data, true);
  return out;
}

/** The share of a window's energy that sits at one frequency (a Goertzel filter against the total energy). */
export function toneShare(pcm: Int16Array, rate: number, hz: number): number {
  const k = 2 * Math.cos((2 * Math.PI * hz) / rate);
  let s1 = 0, s2 = 0, total = 0, active = 0;
  for (let i = 0; i < pcm.length; i++) { const x = pcm[i]! / 32768; const s0 = x + k * s1 - s2; s2 = s1; s1 = s0; total += x * x; if (Math.abs(x) > 0.02) active++; }
  if (total === 0 || active === 0) return 0;
  const power = s1 * s1 + s2 * s2 - k * s1 * s2;
  return Math.min(1, (2 * power) / (active * total));        // measured over the part of the window that has sound in it
}

/** A 16 kHz stereo WAV: silence, with 1 kHz bursts at the given times (seconds) of the given length. */
export function wavWithBursts(totalSeconds: number, bursts: Array<{ at: number; seconds: number; hz?: number }>): Uint8Array {
  const rate = 16000, frames = Math.round(rate * totalSeconds), data = frames * 4;
  const out = new Uint8Array(44 + data), view = new DataView(out.buffer);
  const tag = (at: number, text: string) => [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  tag(0, "RIFF"); view.setUint32(4, 36 + data, true); tag(8, "WAVE"); tag(12, "fmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 2, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 4, true);
  view.setUint16(32, 4, true); view.setUint16(34, 16, true); tag(36, "data"); view.setUint32(40, data, true);
  for (const b of bursts) {
    for (let i = Math.round(b.at * rate); i < Math.min(frames, Math.round((b.at + b.seconds) * rate)); i++) {
      const v = Math.round(12000 * Math.sin((2 * Math.PI * (b.hz ?? 1000) * i) / rate));
      view.setInt16(44 + i * 4, v, true); view.setInt16(46 + i * 4, v, true);
    }
  }
  return out;
}
