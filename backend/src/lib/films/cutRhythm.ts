import { SEAM_SECONDS } from "@/lib/videos/editPlan";

/** FILM-CRAFT item 3: shot lengths with a rhythm instead of an even split. One anchor shot at about 1.75 times the average (the shot that carries the longest line,
 *  else the first), one short shot at about half (a silent shot, never first or last), the rest share what is left, and no three equal lengths in a row. Whole seconds
 *  (clips are generated whole); a shot with words keeps 0.4 s a word. The lengths add up to `content` plus the overlap of every blended seam, so the film length holds. */
export const RHYTHM_MIN = 3, RHYTHM_MAX = 10, SECONDS_PER_WORD = 0.4;
export function cutRhythm(input: { content: number; shots: ReadonlyArray<{ words: number }>; blended: number }): number[] {
  const n = input.shots.length;
  const total = Math.max(n * RHYTHM_MIN, Math.round(input.content + SEAM_SECONDS * input.blended));
  const need = input.shots.map((shot) => Math.min(RHYTHM_MAX, Math.max(RHYTHM_MIN, Math.ceil(shot.words * SECONDS_PER_WORD))));
  const even = (): number[] => { const base = Math.floor(total / n), extra = total % n; return Array.from({ length: n }, (_, i) => Math.min(RHYTHM_MAX, Math.max(need[i]!, base + (i < extra ? 1 : 0)))); };
  if (n < 4 || total > n * RHYTHM_MAX) return even();
  const avg = total / n;
  // The anchor: the shot with the most words (the first on a tie or with none). The short shot: a silent middle shot, the one nearest the middle.
  let anchor = 0;
  input.shots.forEach((shot, i) => { if (shot.words > input.shots[anchor]!.words) anchor = i; });
  const middle = (n - 1) / 2;
  const silent = input.shots.map((shot, i) => ({ shot, i })).filter(({ shot, i }) => shot.words === 0 && i > 0 && i < n - 1 && i !== anchor).sort((a, b) => Math.abs(a.i - middle) - Math.abs(b.i - middle));
  if (!silent.length) return even();
  const short = silent[0]!.i;
  const out = new Array<number>(n).fill(0);
  out[anchor] = Math.min(RHYTHM_MAX, Math.max(need[anchor]!, Math.round(avg * 1.75)));
  out[short] = Math.max(RHYTHM_MIN, Math.round(avg / 2));
  const others = Array.from({ length: n }, (_, i) => i).filter((i) => i !== anchor && i !== short);
  let rest = total - out[anchor]! - out[short]!;
  if (rest < others.reduce((sum, i) => sum + need[i]!, 0) || rest > others.length * RHYTHM_MAX) return even();
  for (const i of others) out[i] = need[i]!;
  rest -= others.reduce((sum, i) => sum + need[i]!, 0);
  // Hand out what is left one second at a time, the longest-needing shots last (round robin keeps them close to each other).
  for (let k = 0; rest > 0 && k < 1000; k++) { const i = others[k % others.length]!; if (out[i]! < RHYTHM_MAX) { out[i] = out[i]! + 1; rest--; } }
  // No three equal in a row: move one second between the shots of the run and a free shot elsewhere.
  const pinned = new Set([anchor, short]);
  for (let pass = 0; pass < 20; pass++) {
    const at = out.findIndex((value, i) => i >= 2 && value === out[i - 1] && value === out[i - 2]);
    if (at < 0) break;
    const run = [at - 2, at - 1, at];
    const up = run.filter((i) => !pinned.has(i) && out[i]! < RHYTHM_MAX).sort((a, b) => Math.abs(b - (at - 1)) - Math.abs(a - (at - 1)))[0];
    const down = others.filter((i) => !run.includes(i) && out[i]! > need[i]! && out[i]! > RHYTHM_MIN)[0] ?? run.filter((i) => !pinned.has(i) && out[i]! > need[i]! && out[i]! > RHYTHM_MIN && i !== up)[0];
    if (up === undefined || down === undefined) break;
    out[up] = out[up]! + 1; out[down] = out[down]! - 1;
  }
  return out;
}
