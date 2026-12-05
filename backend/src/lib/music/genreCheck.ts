// RESTYLE-GENRE-AND-TUNE (D4/L4): a local, offline check of a finished restyle. It uses the tempo and key the Stack already measured
// on the audio (no cloud service, no model): the new tempo must sit in the asked style's usual range, and the tempo and key must still
// match the song it was made from. Nothing here names a model; the style table is data.
export interface GenreCheckInput { style: string; bpm?: number | null; key?: string | null; srcBpm?: number | null; srcKey?: string | null }
export interface GenreCheck { onGenre: boolean | null; tempoKept: boolean | null; keyKept: boolean | null; /** 0 to 1, or null when nothing could be judged. */ score: number | null; line: string }

/** Usual tempo range in beats per minute for a style word. The first match in the style text wins. */
const STYLE_BPM: Array<[RegExp, number, number]> = [
  [/drum\s*(and|&|n)\s*bass|dnb|jungle/, 160, 180], [/reggae|dub\b/, 60, 90], [/lo-?fi|chill|downtempo|trip.?hop/, 60, 95],
  [/hip.?hop|rap|trap/, 70, 150], [/techno|trance/, 120, 150], [/house|disco|dance|edm|electro/, 118, 135],
  [/metal|punk|hardcore/, 140, 220], [/rock/, 100, 170], [/jazz|swing|bossa/, 80, 200], [/blues/, 60, 120],
  [/ballad|slow|lullaby|ambient/, 55, 90], [/country|folk|bluegrass/, 80, 150], [/pop/, 90, 135], [/classical|orchestral|piano/, 50, 140],
];

type Scorer = (input: GenreCheckInput) => { onGenre: boolean | null; score: number | null };
let scorerForTests: Scorer | null = null;
/** Test seam: replaces the genre scorer; null restores it. */
export function __setGenreScorerForTests(scorer: Scorer | null): void { scorerForTests = scorer; }

function genreOf(input: GenreCheckInput): { onGenre: boolean | null; score: number | null } {
  if (scorerForTests) return scorerForTests(input);
  const bpm = input.bpm;
  if (!bpm || !Number.isFinite(bpm)) return { onGenre: null, score: null };
  const style = input.style.toLowerCase();
  // A style that names several genres is on genre when the tempo fits any of them.
  const hits = STYLE_BPM.filter(([re]) => re.test(style));
  if (!hits.length) return { onGenre: null, score: null };
  const fits = hits.some(([, lo, hi]) => bpm >= lo * 0.95 && bpm <= hi * 1.05);
  return { onGenre: fits, score: fits ? 1 : 0 };
}

/** Same pulse within 6 percent, counting half and double time as the same tune. */
function sameTempo(a: number, b: number): boolean { return [1, 0.5, 2].some((m) => Math.abs(a - b * m) / (b * m) <= 0.06); }
const keyName = (k: string): string => k.trim().toLowerCase().replace(/\s+/g, " ");

export function genreCheck(input: GenreCheckInput): GenreCheck {
  const genre = genreOf(input);
  const tempoKept = input.bpm && input.srcBpm ? sameTempo(input.bpm, input.srcBpm) : null;
  const keyKept = input.key && input.srcKey ? keyName(input.key) === keyName(input.srcKey) : null;
  const parts = [genre.score, tempoKept === null ? null : tempoKept ? 1 : 0, keyKept === null ? null : keyKept ? 1 : 0].filter((v): v is number => v !== null);
  const score = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : null;
  const bits: string[] = [];
  if (genre.onGenre === true) bits.push("it fits the style you asked for");
  if (genre.onGenre === false) bits.push("the feel is not quite the style you asked for");
  if (tempoKept === true && keyKept !== false) bits.push("the tune is kept");
  if (tempoKept === false || keyKept === false) bits.push("the tune moved from the original");
  const line = bits.length ? `Restyled: same song, new sound. ${bits[0]![0]!.toUpperCase()}${bits.join("; ").slice(1)}.` : "Restyled: same song, new sound.";
  return { onGenre: genre.onGenre, tempoKept, keyKept, score, line };
}
