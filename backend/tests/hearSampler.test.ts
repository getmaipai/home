import { afterEach, describe, expect, test, spyOn } from "bun:test";
import { createHearSampler, attachHearSampler, __resetHearSamplerCapForTests } from "@/lib/hearSampler";
import type { PersonRow } from "@/types";
import { ambientAllowedFor } from "@/settings/ambientKeys";

afterEach(() => __resetHearSamplerCapForTests());
const frame = (n = 16_000) => new Float32Array(n).fill(0.25);
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

describe("voice socket hear sampler", () => {
  test("skips and clears when disallowed, and skips while speaking", async () => {
    let allowed = false; let talking = false; let calls = 0; let clock = 0;
    const sampler = createHearSampler({ deviceId: "d", sampleRate: 16_000, now: () => clock, isAllowed: () => allowed, speaking: () => talking, classify: async () => { calls++; return { events: [] }; } });
    sampler.pushPcm(frame()); expect(sampler.bufferedSamples).toBe(0);
    clock += 1000; allowed = true; talking = true; sampler.pushPcm(frame()); expect(calls).toBe(0);
    clock += 1000; talking = false; sampler.pushPcm(frame()); await flush(); expect(calls).toBe(1);
    sampler.close(); expect(sampler.bufferedSamples).toBe(0);
  });
  test("reads the switches at most once a second, not on every frame", () => {
    let reads = 0; let clock = 0;
    const sampler = createHearSampler({ deviceId: "r", sampleRate: 16_000, now: () => clock, isAllowed: () => { reads++; return true; }, speaking: () => false, classify: async () => ({ events: [] }) });
    for (let i = 0; i < 10; i++) { sampler.pushPcm(new Float32Array(1600)); clock += 90; }
    expect(reads).toBeLessThanOrEqual(2);
    sampler.close();
  });
  test("drops windows in flight, backs off missing model, and caps concurrent calls at eight", async () => {
    let release!: (value: { events: [] }) => void; let calls = 0;
    const held = createHearSampler({ deviceId: "held", sampleRate: 16_000, isAllowed: () => true, speaking: () => false, classify: () => { calls++; return new Promise((r) => { release = r; }); } });
    held.pushPcm(frame()); held.pushPcm(frame()); expect(calls).toBe(1); release({ events: [] }); await flush(); held.close();
    let now = 0; let missingCalls = 0;
    const missing = createHearSampler({ deviceId: "missing", sampleRate: 16_000, now: () => now, isAllowed: () => true, speaking: () => false, classify: async () => { missingCalls++; return { events: [], status: "not_installed" }; } });
    missing.pushPcm(frame()); await flush(); missing.pushPcm(frame()); await flush(); expect(missingCalls).toBe(1);
    now = 60_001; missing.pushPcm(frame()); await flush(); expect(missingCalls).toBe(2); missing.close();
    let finish!: () => void; let active = 0; let maximum = 0;
    const samplers = Array.from({ length: 9 }, (_, i) => createHearSampler({ deviceId: `cap${i}`, sampleRate: 16_000, isAllowed: () => true, speaking: () => false, classify: async () => { active++; maximum = Math.max(maximum, active); await new Promise<void>((r) => { finish = r; }); active--; return { events: [] }; } }));
    for (const sampler of samplers) sampler.pushPcm(frame()); expect(maximum).toBe(8);
    finish(); await flush(); for (const sampler of samplers) sampler.close();
  });
  test("keeps at most two seconds, samples at most once per second, and never logs", async () => {
    const logSpy = spyOn(console, "log").mockImplementation(() => {}); let seen: Uint8Array[] = [];
    const sampler = createHearSampler({ deviceId: "d", sampleRate: 16_000, isAllowed: () => true, speaking: () => false, classify: async (pcm) => { seen.push(pcm); return { events: [] }; } });
    sampler.pushPcm(frame(40_000)); await flush(); expect(seen[0]?.byteLength).toBe(64_000); expect(seen).toHaveLength(1);
    sampler.pushPcm(frame(8_000)); await flush(); expect(seen).toHaveLength(2);
    sampler.pushPcm(frame(8_000)); await flush(); expect(seen).toHaveLength(2);
    sampler.close(); expect(sampler.bufferedSamples).toBe(0); expect(logSpy).not.toHaveBeenCalled(); logSpy.mockRestore();
  });
  test("attachment gates children and unsupported device kinds", async () => {
    let calls = 0;
    const person = (role: string) => ({ id: "p", role } as PersonRow);
    let mode: unknown = "none";
    const opts = { deviceId: "d", person: person("child"), deviceKind: "robot", sampleRate: 16_000, isAllowed: (who: PersonRow | null) => ambientAllowedFor("d", who, { householdEnabled: true, deviceMode: mode, deviceKind: "robot" }), classify: async () => { calls++; return { events: [] }; } };
    const child = attachHearSampler(opts); child?.pushPcm(frame()); expect(calls).toBe(0); child?.close();
    expect(attachHearSampler({ ...opts, person: person("adult"), deviceKind: "phone" })).toBeNull();
    const off = attachHearSampler({ ...opts, person: person("adult") }); off?.pushPcm(frame()); expect(calls).toBe(0); off?.close();
    mode = "continual";
    const adult = attachHearSampler({ ...opts, person: person("adult") }); adult?.pushPcm(frame()); await flush(); expect(calls).toBe(1); adult?.close();
  });
});
