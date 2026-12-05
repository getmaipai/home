// VOICES-05: voice packs from the catalog. A catalog voice package is a signed target under `voices/<id>/<version>`; the owner
// and admin Install list shows the newest version of each, and installing one goes through the store's own signed install
// (routes/store.ts). The catalog's own check rejects non-commercial licences, a missing attribution line and a named person
// without a consent file before a pack is ever published, so the hub only lists what passed.
import type { TargetEntry } from "@/lib/storeIndex";

export interface VoicePackRow { id: string; version: string; targetPath: string; channel: "stable" | "beta"; installed: boolean }

const TARGET = /^voices\/([a-z0-9][a-z0-9-]*)\/(\d+)\.(\d+)\.(\d+)$/;

const compare = (a: number[], b: number[]): number => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;

export function voicePackRows(targets: Record<string, TargetEntry>, isInstalled: (id: string) => boolean): VoicePackRow[] {
  const newest = new Map<string, { parts: number[]; row: VoicePackRow }>();
  for (const [targetPath, entry] of Object.entries(targets)) {
    const match = TARGET.exec(targetPath);
    if (!match) continue;
    const id = match[1]!;
    const parts = [Number(match[2]), Number(match[3]), Number(match[4])];
    const held = newest.get(id);
    if (held && compare(parts, held.parts) <= 0) continue;
    newest.set(id, { parts, row: { id, version: parts.join("."), targetPath, channel: entry.custom.channel, installed: isInstalled(id) } });
  }
  return [...newest.values()].map((item) => item.row).sort((a, b) => a.id.localeCompare(b.id));
}
