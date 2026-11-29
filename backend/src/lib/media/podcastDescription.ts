// EPISODE-DESC-01: an episode's notes usually open with what the episode is about and then run into the show's own links and promotions (follow us, merch,
// a voicemail line, a sponsor's code, the hosting company's privacy line). The page shows the first part and keeps the rest behind a More button.

const PROMO = /\b(follow (us|me|the show|along)|instagram|twitter|facebook|tiktok|bluesky|threads|patreon|merch|newsletter|discord|subscribe|rate (and|&) review|leave (us )?a (review|voicemail)|ad[- ]free|ad ?choices|promo code|use code|discount|sponsor(ed|s)? by|brought to you by|hosted on|omnystudio|acast\.com|megaphone\.fm|support (the show|us)|tickets?|live show|submit your|join (our|the)|vote for|visit|go to|click here|learn more|https?:\/\/|www\.|[a-z0-9-]+\.(com|net|org|fm|co)\b|@[a-z0-9_]{3,})/i;
const BULLET = /^\s*([•\-*–·▪]|\d+[.)])\s+/;

const isPromoLine = (line: string): boolean => {
  const text = line.trim();
  if (text === "") return false;
  return BULLET.test(text) ? PROMO.test(text) || text.length < 90 : PROMO.test(text) && text.length < 220;
};

/** The notes cut where the episode's own text ends: `main` is what the episode is about, `more` the links and promotions after it ("" when there are none). */
export function splitEpisodeDescription(description: string | null | undefined): { main: string; more: string } {
  const text = (description ?? "").replace(/\r\n?/g, "\n").trim();
  if (text === "") return { main: "", more: "" };
  const lines = text.split("\n");
  let cut = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (!isPromoLine(lines[index]!)) continue;
    // A lone promo-looking line in the middle of the notes is not the start of the tail: the tail must be mostly promotions up to the end.
    const rest = lines.slice(index).filter((line) => line.trim() !== "");
    if (rest.filter(isPromoLine).length * 3 >= rest.length * 2) { cut = index; break; }
  }
  if (cut < 0) return { main: text, more: "" };
  const main = lines.slice(0, cut).join("\n").trim();
  const more = lines.slice(cut).join("\n").trim();
  return main === "" ? { main: text, more: "" } : { main, more };
}

/** The episode's number: the feed's own, or "Ep. 303" / "Episode #303" / "#303" in the title or the first lines of the notes; null when none says. */
export function episodeNumberOf(item: { episode?: number | null; title?: string | null }, notes: string): number | null {
  if (typeof item.episode === "number" && item.episode > 0) return item.episode;
  const found = /\b(?:ep(?:isode)?\.?\s*#?|#)\s*(\d{1,4})\b/i.exec(`${item.title ?? ""}\n${notes.slice(0, 600)}`);
  return found ? Number(found[1]) : null;
}
