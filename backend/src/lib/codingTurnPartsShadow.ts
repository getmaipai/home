// CODE-08 step 2: the structural shadow compare. Source messages against their part rows: counts, order, per-field values, per-kind counts and checksums.
// The report carries ids, field names and counts only, never message content (a difference must be loggable).
import { canonicalJson, partKindsOf, partsDigest, sha256, type CodingMessageRow, type TurnPartRow } from "@/lib/codingTurnParts";

export type ShadowDifference =
  | { kind: "missing"; messageId: string }
  | { kind: "extra"; messageId: string }
  | { kind: "duplicate"; messageId: string }
  | { kind: "order" }
  | { kind: "field"; messageId: string; field: "parts" | "role" | "seq" | "created_at" | "hlc" };

export interface ShadowReport {
  ok: boolean;
  messageCount: number;
  partCount: number;
  sourceChecksum: string;
  partsChecksum: string;
  perKind: Record<string, { source: number; parts: number }>;
  differences: ShadowDifference[];
  /** Messages left out of the compare because their parts JSON is over the copy limit (ids only). */
  skippedTooLarge: string[];
}

interface Norm { id: string; seq: number; role: string; createdAt: string; hlc: string; digest: string }

const line = (n: Norm): string => `${n.id}|${n.seq}|${n.role}|${n.createdAt}|${n.hlc}|${n.digest}`;
const checksum = (list: Norm[]): string => sha256([...list].sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id)).map(line).join("\n"));

export function compareTurnParts(allMessages: CodingMessageRow[], partRows: TurnPartRow[], maxPartsChars?: number): ShadowReport {
  const skippedTooLarge = maxPartsChars === undefined ? [] : allMessages.filter((m) => JSON.stringify(m.parts).length > maxPartsChars).map((m) => m.id);
  const skipped = new Set(skippedTooLarge);
  const messages = allMessages.filter((m) => !skipped.has(m.id));
  partRows = partRows.filter((p) => !skipped.has(p.messageId));
  const src: Norm[] = messages.map((m) => ({ id: m.id, seq: m.seq, role: m.role, createdAt: m.createdAt, hlc: m.hlc, digest: partsDigest(m.parts) }));
  const dst: Norm[] = partRows.map((p) => ({ id: p.messageId, seq: p.seq, role: p.role, createdAt: p.messageCreatedAt, hlc: p.sourceHlc, digest: partsDigest(p.parts) }));
  const differences: ShadowDifference[] = [];
  const seen = new Map<string, Norm>();
  for (const d of dst) {
    if (seen.has(d.id)) { differences.push({ kind: "duplicate", messageId: d.id }); continue; }
    seen.set(d.id, d);
  }
  const srcIds = new Set(src.map((s) => s.id));
  for (const s of src) {
    const d = seen.get(s.id);
    if (!d) { differences.push({ kind: "missing", messageId: s.id }); continue; }
    if (d.digest !== s.digest) differences.push({ kind: "field", messageId: s.id, field: "parts" });
    if (d.role !== s.role) differences.push({ kind: "field", messageId: s.id, field: "role" });
    if (d.seq !== s.seq) differences.push({ kind: "field", messageId: s.id, field: "seq" });
    if (d.createdAt !== s.createdAt) differences.push({ kind: "field", messageId: s.id, field: "created_at" });
    if (d.hlc !== s.hlc) differences.push({ kind: "field", messageId: s.id, field: "hlc" });
  }
  for (const d of seen.values()) if (!srcIds.has(d.id)) differences.push({ kind: "extra", messageId: d.id });
  const order = (list: Norm[]): string[] => [...list].sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id)).map((n) => n.id).filter((id) => srcIds.has(id) && seen.has(id));
  const srcOrder = order(src);
  const dstOrder = order([...seen.values()]);
  if (canonicalJson(srcOrder) !== canonicalJson(dstOrder)) differences.push({ kind: "order" });
  const sourceKinds = partKindsOf(messages.flatMap((m) => m.parts));
  const partKinds = partKindsOf(partRows.flatMap((p) => p.parts));
  const perKind: ShadowReport["perKind"] = {};
  for (const k of new Set([...Object.keys(sourceKinds), ...Object.keys(partKinds)])) perKind[k] = { source: sourceKinds[k] ?? 0, parts: partKinds[k] ?? 0 };
  return { ok: differences.length === 0, messageCount: src.length, partCount: dst.length, sourceChecksum: checksum(src), partsChecksum: checksum(dst), perKind, differences, skippedTooLarge };
}
