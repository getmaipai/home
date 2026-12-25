import { getStackClient } from "@/lib/stackEngine";
import { TIMEOUTS } from "@/lib/timeouts";

export type ClassifyResult = { events: Array<{ class: string; score: number }>; status?: "not_installed" };
export async function classifyWindow(pcm16: Uint8Array, sampleRate: number): Promise<ClassifyResult> {
  try {
    if (!Number.isInteger(sampleRate) || sampleRate <= 0 || pcm16.byteLength > sampleRate * 2 * 4) return { events: [] };
    const result = await getStackClient().audioEvents?.(pcm16, sampleRate, { signal: AbortSignal.timeout(TIMEOUTS.audioEventsMs) });
    return { events: result?.data.events ?? [] };
  } catch (error) {
    const failure = error as { status?: number; refusalKind?: string; body?: string; code?: string };
    if (failure.status === 404 && (failure.refusalKind === "component_not_ready" || failure.code === "component_not_ready" || failure.body?.includes("component_not_ready"))) return { events: [], status: "not_installed" };
    return { events: [] };
  }
}
