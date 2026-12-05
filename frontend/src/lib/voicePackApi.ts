// VOICES-05: voice packs from the catalog, for the owner and admin Install list (the hub's /api/store routes).
import { requestJson } from "@/lib/api";

export interface VoicePack { id: string; version: string; targetPath: string; channel: "stable" | "beta"; installed: boolean }
export interface VoicePackIndex { source: { kind: "dir"; dir: string } | { kind: "url"; baseUrl: string }; trust: { rootPublicKeysPem: string[]; rootThreshold?: number } }

const post = <T,>(url: string, body: unknown) => requestJson<T>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const voicePackApi = {
  list: (index: VoicePackIndex) => post<{ packs: VoicePack[] }>("/api/store/voice-packs", index),
  install: (pack: VoicePack, index: VoicePackIndex) => post<{ version: string; smokeOk: boolean; smokeMessage: string }>(`/api/store/installs/${encodeURIComponent(pack.id)}`, { targetPath: pack.targetPath, ...index }),
};
