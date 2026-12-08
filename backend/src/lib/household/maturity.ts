import { isAdultBand } from "@/lib/audience";
// HL-03: the maturity cap a person's age puts on the household's media. A child sees G and PG, a teen up to PG-13, an adult
// everything. An unrated or unknown title is hidden from a minor, and an unknown band counts as a child (fails toward the minor).
const RANK: Record<string, number> = {
  "G": 0, "TV-Y": 0, "TV-Y7": 0, "TV-G": 0, "NR-KIDS": 0,
  "PG": 1, "TV-PG": 1,
  "PG-13": 2, "TV-14": 2,
  "R": 3, "TV-MA": 3, "NC-17": 4, "X": 4,
};
const CAP: Record<string, number> = { child: 1, teen: 2, adult: 4 };

/** The rating's rank, or null when it is empty or not one this table knows. A country prefix ("gb/15") is not read: it is unknown. */
export function ratingRank(rating: unknown): number | null {
  if (typeof rating !== "string") return null;
  const key = rating.trim().toUpperCase();
  return Object.hasOwn(RANK, key) ? RANK[key]! : null;
}

/** True when a person in this band may be shown a title with this rating. */
export function maturityAllows(band: string, rating: unknown): boolean {
  const cap = CAP[band] ?? CAP.child!;
  if (isAdultBand(band)) return true;
  const rank = ratingRank(rating);
  return rank !== null && rank <= cap;
}
