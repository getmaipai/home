import { Database } from "bun:sqlite";
import { chmodSync, closeSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { decryptSecret } from "@/lib/secrets";
import { findPlaceDuplicates, type DuplicatePlaceRow, type DuplicateLandmarkRow } from "@/lib/placeDuplicates";

const args = process.argv.slice(2);
let dbPath = join(dataDir, "hub.db"); let outPath: string | undefined;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--db" && args[i + 1]) dbPath = args[++i]!;
  else if (args[i] === "--out" && args[i + 1]) outPath = args[++i]!;
  else throw new Error(`Unknown or incomplete argument: ${args[i]}`);
}
const db = new Database(dbPath, { readonly: true });
let unreadable = 0; // rows this key cannot decrypt: a clean zero must not hide them
try {
  const places: DuplicatePlaceRow[] = db.query("SELECT id, name FROM entities WHERE kind = 'place' AND place_kind = 'area' ORDER BY id").all() as DuplicatePlaceRow[];
  const byId = new Map<string, DuplicatePlaceRow>(places.map((p) => [p.id, { ...p, views: [], landmarks: [] }]));
  for (const row of db.query("SELECT place_id, model_sha256, embedding_encrypted FROM place_views").all() as Array<{place_id:string;model_sha256:string;embedding_encrypted:string}>) {
    const place = byId.get(row.place_id); if (!place) continue;
    try { const vector = JSON.parse(decryptSecret(row.embedding_encrypted)) as number[]; if (Array.isArray(vector) && vector.every(Number.isFinite)) place.views.push({ modelSha256: row.model_sha256, vector }); } catch { unreadable++; }
  }
  const landmarks: DuplicateLandmarkRow[] = [];
  for (const row of db.query("SELECT place_id, class, detail_encrypted FROM place_landmarks").all() as Array<{place_id:string;class:string;detail_encrypted:string}>) {
    try { const detail = JSON.parse(decryptSecret(row.detail_encrypted)) as {label?: unknown}; if (typeof detail.label === "string") { landmarks.push({ placeId: row.place_id, class: row.class, label: detail.label }); byId.get(row.place_id)?.landmarks.push({ id: "", class: row.class as never, label: detail.label, bearing_deg: 0, brand: null, stability: 1, distinctiveness: 1, times_seen: 1, times_missed: 0 }); } } catch { unreadable++; }
  }
  const result = findPlaceDuplicates([...byId.values()], landmarks);
  console.log(`Probable duplicate room groups: ${result.groups.length}`);
  console.log(`Duplicate object label counts: ${result.objects.length}`);
  console.log(`Unreadable rows left out: ${unreadable}`);
  if (outPath) {
    const lines = ["# Duplicate place report", "", `Room groups: ${result.groups.length}`, `Duplicate object counts: ${result.objects.length}`, `Unreadable rows left out: ${unreadable}`, "", "## Room groups", ""];
    for (const group of result.groups) lines.push(`- ${group.names.join(" / ")} (${group.reasons.join(", ")}; ${group.placeIds.length} places)`);
    lines.push("", "## Duplicate objects", "");
    for (const item of result.objects) lines.push(`- ${item.label} (${item.class}) in ${byId.get(item.placeId)?.name ?? item.placeId}: ${item.count}`);
    const fd = openSync(outPath, "w", 0o600); try { writeFileSync(fd, `${lines.join("\n")}\n`); } finally { closeSync(fd); chmodSync(outPath, 0o600); }
  }
} finally { db.close(); }
