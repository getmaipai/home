#!/usr/bin/env bun
/**
 * Duplex voice client for manual testing.
 *
 * Usage:
 *   bun backend/scripts/duplex-client.ts --url ws://HOST:PORT/api/voice/duplex --wav speech.wav \
 *     [--over second.wav --over-after 800]
 *
 * Optional env DUPLEX_TOKEN is sent as header Authorization: Bearer <token>.
 *
 * The wav must be PCM s16le, 16 kHz, mono. Audio streams as 640-byte binary
 * frames every 20 ms; after the file ends, silence frames keep going for 15 s.
 */

const FRAME_BYTES = 640; // 320 samples of s16le at 16 kHz = 20 ms
const FRAME_MS = 20;
const SILENCE_TAIL_MS = 15_000;
const PLAYED_REPORT_MS = 100;
const SAMPLE_RATE = 16_000;
const BYTES_PER_SAMPLE = 2;

export {};

interface Args {
  url: string;
  wav: string;
  over?: string;
  overAfterMs: number;
}

function parseArgs(argv: string[]): Args | null {
  let url = "";
  let wav = "";
  let over: string | undefined;
  let overAfterMs = 800;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url") url = argv[++i] ?? "";
    else if (arg === "--wav") wav = argv[++i] ?? "";
    else if (arg === "--over") over = argv[++i];
    else if (arg === "--over-after") overAfterMs = Number(argv[++i]);
    else if (arg === "--help" || arg === "-h") return null;
  }
  if (!url || !wav) return null;
  if (!Number.isFinite(overAfterMs)) overAfterMs = 800;
  return { url, wav, over, overAfterMs };
}

function fail(message: string): never {
  console.error(`duplex-client: ${message}`);
  process.exit(1);
}

interface WavInfo {
  pcm: Buffer;
}

/** Parse a minimal WAV file. Requires PCM (format 1), s16le, 16 kHz, mono. */
function readWav(path: string): Promise<WavInfo> {
  const buf = Bun.file(path);
  return buf
    .arrayBuffer()
    .then((ab) => {
      const view = new DataView(ab);
      if (view.byteLength < 44) fail(`${path}: file too small to be a WAV`);
      const tag = (off: number) =>
        String.fromCharCode(view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3));
      if (tag(0) !== "RIFF" || tag(8) !== "WAVE") fail(`${path}: not a RIFF/WAVE file`);
      let fmtFound = false;
      let audioFormat = -1;
      let channels = -1;
      let sampleRate = -1;
      let bitsPerSample = -1;
      let dataOffset = -1;
      let dataLength = -1;
      let pos = 12;
      while (pos + 8 <= view.byteLength) {
        const id = tag(pos);
        const size = view.getUint32(pos + 4, true);
        const body = pos + 8;
        if (id === "fmt ") {
          if (size < 16) fail(`${path}: fmt chunk too small`);
          audioFormat = view.getUint16(body + 0, true);
          channels = view.getUint16(body + 2, true);
          sampleRate = view.getUint32(body + 4, true);
          bitsPerSample = view.getUint16(body + 14, true);
          fmtFound = true;
        } else if (id === "data") {
          dataOffset = body;
          dataLength = size;
        }
        pos = body + size + (size % 2);
      }
      if (!fmtFound) fail(`${path}: missing fmt chunk`);
      if (audioFormat !== 1) fail(`${path}: format ${audioFormat}, expected PCM (1)`);
      if (channels !== 1) fail(`${path}: ${channels} channels, expected mono`);
      if (sampleRate !== SAMPLE_RATE) fail(`${path}: ${sampleRate} Hz, expected ${SAMPLE_RATE} Hz`);
      if (bitsPerSample !== 16) fail(`${path}: ${bitsPerSample}-bit, expected 16-bit s16le`);
      if (dataOffset < 0) fail(`${path}: missing data chunk`);
      const pcm = Buffer.from(ab.slice(dataOffset, dataOffset + Math.min(dataLength, view.byteLength - dataOffset)));
      return { pcm };
    })
    .catch((err) => fail(`could not read ${path}: ${err instanceof Error ? err.message : String(err)}`));
}

async function main() {
  const usage = `usage: bun backend/scripts/duplex-client.ts --url ws://HOST:PORT/api/voice/duplex --wav speech.wav [--over second.wav --over-after 800]`;
  const args = parseArgs(process.argv.slice(2));
  if (!args) fail(usage);

  const first = await readWav(args.wav);
  let second: WavInfo | null = null;
  if (args.over) second = await readWav(args.over);

  const headers: Record<string, string> = {};
  const token = process.env.DUPLEX_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (process.env.DUPLEX_COOKIE) { headers.Cookie = process.env.DUPLEX_COOKIE; headers.Origin = new URL(args.url.replace(/^ws/, "http")).origin; }

  const ws = new WebSocket(args.url, { headers });
  const start = performance.now();
  const t0 = () => Math.round(performance.now() - start);

  const timers: ReturnType<typeof setTimeout>[] = [];
  let closed = false;
  let replyAudioStarted = false;
  let firstReplyAudioMs = -1;
  let totalReplyMs = -1;
  let lastPlayedReportMs = -PLAYED_REPORT_MS;
  let bytesReceived = 0;
  let lastReplyAudioAtMs = -1;
  let flushMessagesSeen = 0;
  let generation = 0;

  ws.binaryType = "arraybuffer";

  ws.onopen = () => {
    console.log(`[${t0()}ms] connected to ${args.url}`);
    sendJson({ type: "hello", endpoint: "test", device: "duplex-client" });
    streamFile(first.pcm, 0);
  };

  ws.onerror = () => {
    console.error(`[${t0()}ms] websocket error on ${args.url}`);
  };

  ws.onclose = (ev) => {
    if (closed) return;
    closed = true;
    finishAllTimers();
    console.log(`[${t0()}ms] closed (code ${ev.code}${ev.reason ? `, reason: ${ev.reason}` : ""})`);
    printSummary();
  };

  ws.onmessage = (ev) => {
    if (typeof ev.data === "string") {
      let msg: Record<string, unknown> = {};
      try {
        msg = JSON.parse(ev.data) as Record<string, unknown>;
      } catch {
        console.log(`[${t0()}ms] text: ${ev.data}`);
        return;
      }
      console.log(`[${t0()}ms] <- ${JSON.stringify(msg)}`);
      const type = typeof msg.type === "string" ? msg.type : "";
      if (type.toLowerCase().includes("flush")) flushMessagesSeen++;
      if (typeof msg.generation === "number") generation = msg.generation;
      return;
    }
    const ab = ev.data as ArrayBuffer;
    bytesReceived += ab.byteLength;
    lastReplyAudioAtMs = t0();
    if (!replyAudioStarted) {
      replyAudioStarted = true;
      firstReplyAudioMs = t0();
      console.log(`[${firstReplyAudioMs}ms] first reply audio (${ab.byteLength} bytes)`);
      // With --over, start mixing the second file into the mic
      // --over-after ms after the first reply audio.
      if (second) {
        const overTimer = setTimeout(() => {
          if (closed || ws.readyState !== WebSocket.OPEN) return;
          console.log(`[${t0()}ms] mixing in ${args.over}`);
          sendJson({ type: "mix", action: "start", source: args.over });
          streamFile(second.pcm, 0);
        }, args.overAfterMs);
        timers.push(overTimer);
      }
      // Report playback progress every 100 ms based on bytes received so far.
      const reportTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          clearInterval(reportTimer);
          return;
        }
        const ms = Math.round((bytesReceived / (SAMPLE_RATE * BYTES_PER_SAMPLE)) * 1000);
        if (ms - lastPlayedReportMs >= PLAYED_REPORT_MS) {
          lastPlayedReportMs = ms;
          sendJson({ type: "played", generation, ms });
        }
      }, PLAYED_REPORT_MS);
      timers.push(reportTimer as unknown as ReturnType<typeof setTimeout>);
    }
  };

  function sendJson(obj: Record<string, unknown>) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  /** Stream a PCM buffer in 640-byte frames every 20 ms, starting after delayMs. */
  function streamFile(pcm: Buffer, delayMs: number) {
    const timer = setTimeout(() => {
      let offset = 0;
      const tick = () => {
        if (closed || ws.readyState !== WebSocket.OPEN) return;
        const end = Math.min(offset + FRAME_BYTES, pcm.length);
        const frame = pcm.subarray(offset, end);
        if (frame.length > 0) ws.send(frame);
        offset = end;
        if (offset < pcm.length) {
          const next = setTimeout(tick, FRAME_MS);
          timers.push(next);
        }
      };
      tick();
    }, delayMs);
    timers.push(timer);
  }

  // After the first file finishes streaming, keep sending silence for 15 s.
  const firstDurationMs = Math.ceil((first.pcm.length / (SAMPLE_RATE * BYTES_PER_SAMPLE)) * 1000);
  const silenceTimer = setTimeout(() => {
    if (closed || ws.readyState !== WebSocket.OPEN) return;
    const silenceFrame = Buffer.alloc(FRAME_BYTES);
    const deadline = Date.now() + SILENCE_TAIL_MS;
    const tick = () => {
      if (closed || ws.readyState !== WebSocket.OPEN || Date.now() > deadline) return;
      ws.send(silenceFrame);
      const next = setTimeout(tick, FRAME_MS);
      timers.push(next);
    };
    tick();
  }, firstDurationMs);
  timers.push(silenceTimer);

  function finishAllTimers() {
    for (const t of timers) {
      clearTimeout(t);
      clearInterval(t as unknown as ReturnType<typeof setInterval>);
    }
  }

  function printSummary() {
    const speechEndMs = firstDurationMs;
    console.log("--- summary ---");
    console.log(`first reply audio: ${firstReplyAudioMs >= 0 ? firstReplyAudioMs - speechEndMs : "n/a"} ms after end of speech`);
    const replySpanMs = replyAudioStarted && lastReplyAudioAtMs >= 0 ? lastReplyAudioAtMs - firstReplyAudioMs : -1;
    const total = totalReplyMs >= 0 ? Math.min(totalReplyMs, replySpanMs >= 0 ? replySpanMs : totalReplyMs) : replySpanMs;
    console.log(`total reply ms: ${total >= 0 ? total : "n/a"}`);
    console.log(`flush messages seen: ${flushMessagesSeen}`);
    console.log(`binary audio bytes received: ${bytesReceived}`);
  }

  // Track total reply time: from first reply audio until close or 30 s idle cap.
  const totalTimer = setTimeout(() => {
    if (replyAudioStarted && totalReplyMs < 0) {
      totalReplyMs = t0();
      finishAllTimers();
      if (ws.readyState === WebSocket.OPEN) ws.close();
    }
  }, 30_000);
  timers.push(totalTimer);

  const originalOnClose = ws.onclose;
  ws.onclose = (ev) => {
    if (replyAudioStarted && totalReplyMs < 0) totalReplyMs = t0();
    originalOnClose?.call(ws, ev);
  };
}

await main();