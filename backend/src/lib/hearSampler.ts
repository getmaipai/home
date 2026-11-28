import type { PersonRow } from "@/types";
import type { HearEvent } from "@/lib/hear";
import type { ClassifyResult } from "@/lib/hearStack";

export type HearSamplerOptions = {
  deviceId: string;
  sampleRate: number;
  now?: () => number;
  classify: (pcm16: Uint8Array, sampleRate: number) => Promise<ClassifyResult>;
  decide?: (events: ClassifyResult["events"], now: number, deviceId: string) => HearEvent | null;
  notify?: (event: HearEvent, deviceId: string) => Promise<void> | void;
  isAllowed: () => boolean;
  speaking: () => boolean;
};
let activeClassifications = 0;
const MAX_ACTIVE = 8;

export function createHearSampler(options: HearSamplerOptions) {
  const now = options.now ?? Date.now;
  const capacity = options.sampleRate * 2;
  const ring = new Float32Array(capacity);
  let write = 0; let length = 0; let sinceWindow = 0; let inFlight = false; let closed = false; let notInstalledUntil = 0; let lastCheckAt = Number.NEGATIVE_INFINITY; let lastAllowed = false;
  const clear = () => { ring.fill(0); write = 0; length = 0; sinceWindow = 0; };
  const pcmWindow = () => {
    const count = Math.min(length, capacity); const samples = new Float32Array(count);
    const start = (write - count + capacity) % capacity;
    for (let i = 0; i < count; i++) samples[i] = ring[(start + i) % capacity]!;
    const bytes = new Uint8Array(count * 2); const view = new DataView(bytes.buffer);
    for (let i = 0; i < count; i++) { const value = Math.max(-1, Math.min(1, samples[i]!)); view.setInt16(i * 2, value < 0 ? value * 32768 : value * 32767, true); }
    samples.fill(0);
    return bytes;
  };
  const runWindow = () => {
    if (closed) return;
    let allowed = false;
    try { allowed = options.isAllowed(); } catch { clear(); return; }
    if (!allowed) { clear(); return; }
    if (options.speaking()) return;
    if (now() < notInstalledUntil || inFlight || activeClassifications >= MAX_ACTIVE) return;
    inFlight = true; activeClassifications++;
    const pcm = pcmWindow();
    void (async () => {
      try {
        const result = await options.classify(pcm, options.sampleRate);
        if (result.status === "not_installed") { notInstalledUntil = now() + 60_000; return; }
        if (options.decide && options.notify) {
          const event = options.decide(result.events, now(), options.deviceId);
          if (event) await options.notify(event, options.deviceId);
        }
      } catch { /* classifier and notification failures never affect voice */ }
      finally { pcm.fill(0); inFlight = false; activeClassifications--; }
    })();
  };
  return {
    pushPcm(frame: Float32Array) {
      if (closed) return;
      // The switches are read at most once a second (a frame arrives about ten times a second); audio is buffered only while the last read said yes.
      const at = now();
      if (at - lastCheckAt >= 1000 || lastCheckAt === Number.NEGATIVE_INFINITY) {
        lastCheckAt = at;
        try { lastAllowed = options.isAllowed(); } catch { lastAllowed = false; }
      }
      if (!lastAllowed) { clear(); return; }
      for (let i = 0; i < frame.length; i++) { ring[write] = frame[i]!; write = (write + 1) % capacity; length = Math.min(capacity, length + 1); }
      sinceWindow += frame.length;
      while (sinceWindow >= options.sampleRate) { sinceWindow -= options.sampleRate; runWindow(); }
    },
    close() { closed = true; clear(); },
    get bufferedSamples() { return length; },
  };
}

export function attachHearSampler<T extends PersonRow>(options: Omit<HearSamplerOptions, "isAllowed" | "speaking" | "decide" | "notify"> & {
  person: T | null; deviceKind: string; isAllowed: (person: T | null) => boolean; speaking?: () => boolean;
  decide?: HearSamplerOptions["decide"]; notify?: HearSamplerOptions["notify"];
}): ReturnType<typeof createHearSampler> | null {
  if (!["robot", "hub", "pod"].includes(options.deviceKind)) return null;
  return createHearSampler({ ...options, isAllowed: () => options.isAllowed(options.person), speaking: options.speaking ?? (() => false) });
}

export function __resetHearSamplerCapForTests() { activeClassifications = 0; }
