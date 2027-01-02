import { canonicalPlaceLabel } from "@/lib/placeLabels";
import { ACCEPT_SCORE, cosine, rankPlaces, type PlaceCandidate, type PlaceThing } from "@/lib/placeMatch";

export interface DuplicatePlaceRow {
  id: string;
  name: string;
  views: Array<{ modelSha256: string; vector: number[] }>;
  landmarks: PlaceThing[];
}
export interface DuplicateLandmarkRow { placeId: string; class: string; label: string }
export interface PlaceDuplicateGroup { placeIds: string[]; names: string[]; reasons: Array<"same_name" | "matching_views"> }
export interface DuplicateObjectCount { placeId: string; label: string; class: string; count: number }

function wholeViewScore(query: number[][], known: number[][]): number {
  if (!query.length || !known.length) return 0;
  return query.reduce((sum, view) => sum + Math.max(...known.map((other) => cosine(view, other))), 0) / query.length;
}

export function findPlaceDuplicates(places: DuplicatePlaceRow[], landmarks: DuplicateLandmarkRow[]) {
  const edges: Array<{ a: number; b: number; reasons: Set<"same_name" | "matching_views"> }> = [];
  for (let i = 0; i < places.length; i++) for (let j = i + 1; j < places.length; j++) {
    const a = places[i]!; const b = places[j]!;
    const reasons = new Set<"same_name" | "matching_views">();
    if (canonicalPlaceLabel(a.name) === canonicalPlaceLabel(b.name)) reasons.add("same_name");
    const shared = new Set(a.views.map((v) => v.modelSha256).filter((sha) => b.views.some((v) => v.modelSha256 === sha)));
    if (shared.size) {
      const av = a.views.filter((v) => shared.has(v.modelSha256)).map((v) => v.vector);
      const bv = b.views.filter((v) => shared.has(v.modelSha256)).map((v) => v.vector);
      const asCandidate: PlaceCandidate = { id: a.id, views: av, things: a.landmarks };
      const bsCandidate: PlaceCandidate = { id: b.id, views: bv, things: b.landmarks };
      const ab = rankPlaces({ views: av, things: a.landmarks }, [bsCandidate])[0]?.score ?? 0;
      const ba = rankPlaces({ views: bv, things: b.landmarks }, [asCandidate])[0]?.score ?? 0;
      if (ab >= ACCEPT_SCORE && ba >= ACCEPT_SCORE && wholeViewScore(av, bv) >= ACCEPT_SCORE && wholeViewScore(bv, av) >= ACCEPT_SCORE) reasons.add("matching_views");
    }
    if (reasons.size) edges.push({ a: i, b: j, reasons });
  }
  const parent = places.map((_, i) => i);
  const root = (i: number): number => parent[i] === i ? i : (parent[i] = root(parent[i]!));
  for (const edge of edges) parent[root(edge.b)] = root(edge.a);
  const components = new Map<number, number[]>();
  for (const edge of edges) { const r = root(edge.a); const xs = components.get(r) ?? []; xs.push(edge.a, edge.b); components.set(r, xs); }
  const groups = [...components.values()].map((indexes) => {
    const unique = [...new Set(indexes)].sort((a, b) => a - b);
    const ids = new Set(unique.map((i) => places[i]!.id));
    const reasons = new Set<"same_name" | "matching_views">();
    for (const edge of edges) if (ids.has(places[edge.a]!.id) && ids.has(places[edge.b]!.id)) for (const reason of edge.reasons) reasons.add(reason);
    return { placeIds: unique.map((i) => places[i]!.id), names: unique.map((i) => places[i]!.name), reasons: [...reasons].sort() };
  });
  const counts = new Map<string, DuplicateObjectCount>();
  for (const row of landmarks) {
    const label = canonicalPlaceLabel(row.label); const key = `${row.placeId}\0${row.class}\0${label}`;
    const prior = counts.get(key); counts.set(key, { placeId: row.placeId, class: row.class, label, count: (prior?.count ?? 0) + 1 });
  }
  return { groups: groups.sort((a, b) => a.placeIds[0]!.localeCompare(b.placeIds[0]!)), objects: [...counts.values()].filter((x) => x.count > 1).sort((a, b) => a.placeId.localeCompare(b.placeId) || a.label.localeCompare(b.label) || a.class.localeCompare(b.class)) };
}
