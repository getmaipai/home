import { describe, expect, test } from "bun:test";
import { createDuplexSocket, voiceDuplexConfig } from "@/routes/voiceDuplex";
import type { DuplexDeps, TranscriptEvent } from "@/lib/duplexSession";

type FakeWs = {
  sent: (string | ArrayBuffer)[];
  closedWith: [number, string | undefined][];
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
};

function makeFakeWs(): FakeWs {
  const sent: (string | ArrayBuffer)[] = [];
  const closedWith: [number, string | undefined][] = [];
  return {
    sent,
    closedWith,
    send(data) {
      sent.push(data);
    },
    close(code, reason) {
      closedWith.push([code ?? 1005, reason]);
    },
  };
}

/** Capture console.warn lines emitted while `run` executes. */
async function captureWarn(run: () => void | Promise<void>): Promise<string[]> {
  const original = console.warn;
  const lines: string[] = [];
  console.warn = (...args: unknown[]) => {
    lines.push(args.map((arg) => String(arg)).join(" "));
  };
  try {
    await run();
  } finally {
    console.warn = original;
  }
  return lines;
}

function textOf(sent: (string | ArrayBuffer)[]): unknown[] {
  return sent.filter((m): m is string => typeof m === "string").map((m) => JSON.parse(m));
}

function binaryOf(sent: (string | ArrayBuffer)[]): Uint8Array[] {
  return sent
    .filter((m): m is ArrayBuffer => !(typeof m === "string"))
    .map((m) => new Uint8Array(m));
}

type FakeTranscribe = {
  frames: Int16Array[];
  push(pcm: Int16Array): TranscriptEvent[];
};

function makeFakeTranscribe(eventsByFrame: TranscriptEvent[][]): FakeTranscribe {
  const frames: Int16Array[] = [];
  return {
    frames,
    push(pcm) {
      frames.push(pcm);
      return eventsByFrame.shift() ?? [];
    },
  };
}

function makeFakeDeps(transcribe: FakeTranscribe): DuplexDeps & { replies: string[][]; synths: string[] } {
  const replies: string[][] = [];
  const synths: string[] = [];
  return {
    transcribe,
    async *reply(text) {
      replies.push(text.split(" "));
      yield `echo ${text}`;
    },
    async synthesize(sentence) {
      synths.push(sentence);
      return new Int16Array([1, 2, 3]);
    },
    now() {
      return 0;
    },
    replies,
    synths,
  };
}

describe("createDuplexSocket", () => {
  test("accepts hello and routes mic frames to session.audio", () => {
    const transcribe = makeFakeTranscribe([]);
    const deps = makeFakeDeps(transcribe);
    const ws = makeFakeWs();
    const socket = createDuplexSocket(deps, ws);

    socket.message(JSON.stringify({ type: "hello", endpoint: "wss://example.com/api/voice/duplex", device: "nova" }));
    const frame = new Int16Array([10, 20, 30, 40]);
    const buf = frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer;
    socket.message(buf);

    expect(transcribe.frames.length).toBe(1);
    expect(Array.from(transcribe.frames[0]!)).toEqual([10, 20, 30, 40]);
    socket.close();
  });

  test("emits transcript state messages and paced audio for a final result", async () => {
    const transcribe = makeFakeTranscribe([[{ type: "final", text: "hello there" }]]);
    const deps = makeFakeDeps(transcribe);
    const ws = makeFakeWs();
    const socket = createDuplexSocket(deps, ws);

    socket.message(JSON.stringify({ type: "hello", endpoint: "local", device: null }));
    const frame = new Int16Array([1, 2, 3]);
    socket.message(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer);
    // Let the synthesized reply land in the output stream.
    await new Promise((resolve) => setTimeout(resolve, 5));
    socket.tick();
    socket.tick();

    const texts = textOf(ws.sent);
    const types = texts.map((t) => (t as { type?: string }).type);
    expect(types).toContain("transcript");
    expect(types).toContain("state");
    const final = texts.find((t) => (t as { type?: string }).type === "transcript") as {
      role: string;
      text: string;
      final: boolean;
    };
    expect(final.role).toBe("user");
    expect(final.text).toBe("hello there");
    expect(final.final).toBe(true);
    expect(binaryOf(ws.sent).length >= 1).toBe(true);
    expect(deps.synths.length >= 1).toBe(true);
    socket.close();
  });

  test("reports played milliseconds without throwing", () => {
    const transcribe = makeFakeTranscribe([]);
    const deps = makeFakeDeps(transcribe);
    const ws = makeFakeWs();
    const socket = createDuplexSocket(deps, ws);

    socket.message(JSON.stringify({ type: "played", generation: 0, ms: 20 }));
    socket.tick();
    socket.message("{not json");
    socket.message(JSON.stringify({ type: "played", generation: 1, ms: 40 }));

    socket.close();
  });

  test("a session error is logged and closes only this socket with 1011", async () => {
    const other = makeFakeWs();
    const failingTranscribe: FakeTranscribe = {
      frames: [],
      push(pcm) {
        this.frames.push(pcm);
        throw new Error("transcriber fell over");
      },
    };
    const deps = makeFakeDeps(failingTranscribe);
    const ws = makeFakeWs();
    const socket = createDuplexSocket(deps, ws);
    const healthy = makeFakeDeps(makeFakeTranscribe([]));
    const untouched = createDuplexSocket(healthy, other);

    const frame = new Int16Array([1, 2, 3, 4]);
    const buf = frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer;

    const lines = await captureWarn(() => {
      socket.message(buf);
      // A later message on the same socket must be inert, not fatal.
      socket.message(buf);
      socket.tick();
      untouched.message(buf);
    });

    expect(lines.some((line) => line.includes("[duplex] session error:") && line.includes("transcriber fell over"))).toBe(true);
    expect(ws.closedWith).toEqual([[1011, "session error"]]);
    expect(other.closedWith).toEqual([]);
    // The healthy socket kept working.
    expect(textOf(other.sent).length).toBe(0);
    untouched.close();
  });

  test("voiceDuplexConfig exposes isEnabled and makeDeps", () => {
    expect(typeof voiceDuplexConfig.isEnabled()).toBe("boolean");
    expect(voiceDuplexConfig.makeDeps === null || typeof voiceDuplexConfig.makeDeps === "function").toBe(true);
  });
});