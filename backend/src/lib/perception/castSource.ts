// PERCEPT-28 part 3: where the cast of a title comes from. Wikidata names the show, lists its cast (P161) and gives each
// performer an English label, a picture (P18) and a birth date (P569). Only words and file names travel here; the picture itself is fetched
// later, per name, and dropped once its face vector exists.
import { wikimediaFetchJson, entityId, claimText, isUnder18, type FetchJson } from "@/lib/answerImages/wikimedia";
import { tryConsume } from "@/lib/rateLimiter";
import { HOME_USER_AGENT } from "@/lib/outbound";

const WD = "https://www.wikidata.org/w/api.php";
const COMMONS_FILE = "https://commons.wikimedia.org/wiki/Special:FilePath/";
const COMMONS_HOST = "commons.wikimedia.org";
const MAX_CAST = 30;
const HEADSHOT_TIMEOUT_MS = 5_000;
// The same pace as the JSON fetch behind show_images: a person reading an article loads this much in a second.
const PACE = { capacity: 6, refillPerSecond: 1 };

/** A Wikidata description that reads as a film or a television series. */
const SERIES_DESCRIPTION = /\b(films?|movies?|motion pictures?|television series|tv series|television sitcom|sitcom|miniseries|documentary)\b/i;

/** Each remembered name's P18 file, so headshot() needs no second lookup. */
const filesByName = new Map<string, string>();

/** The cast of a title: the first Wikidata hit whose description reads as a film or a television series, then up to 30 of its
 * performers (P161) who have an English label, a picture (P18) and were born at least 18 years ago. Names come back in the cast
 * order Wikidata gives them. */
export async function castOf(title: string, fetchJson: FetchJson = wikimediaFetchJson): Promise<string[]> {
  const search = await fetchJson(`${WD}?action=wbsearchentities&search=${encodeURIComponent(title)}&language=en&type=item&format=json&limit=10`) as {
    search?: Array<{ id?: string; description?: string }>;
  };
  const shows = (search.search ?? []).filter((row): row is { id: string; description: string } => typeof row.id === "string" && /^Q\d+$/.test(row.id) && typeof row.description === "string" && SERIES_DESCRIPTION.test(row.description));
  // A soundtrack or a spin-off can read like the film and list nobody, so the first hit that has a cast wins.
  let ids: string[] = [];
  for (const show of shows.slice(0, 3)) {
    const item = await fetchJson(`${WD}?action=wbgetentities&ids=${show.id}&props=claims&format=json`) as { entities?: Record<string, { claims?: Record<string, unknown[]> }> };
    ids = (item.entities?.[show.id]?.claims?.P161 ?? [])
      .map(entityId)
      .filter((id): id is string => typeof id === "string" && /^Q\d+$/.test(id))
      .slice(0, MAX_CAST);
    if (ids.length > 0) break;
  }
  if (ids.length === 0) return [];

  const people = await fetchJson(`${WD}?action=wbgetentities&ids=${ids.join("%7C")}&props=claims%7Clabels&languages=en&format=json`) as {
    entities?: Record<string, { labels?: Record<string, { value?: string }>; claims?: Record<string, unknown[]> }>;
  };
  const now = new Date();
  const names: string[] = [];
  for (const id of ids) {
    const entity = people.entities?.[id];
    if (!entity) continue;
    const name = entity.labels?.en?.value?.trim();
    if (!name) continue;
    const file = claimText(entity.claims?.P18?.[0]);
    if (!file) continue;
    const birthDate = claimText(entity.claims?.P569?.[0]);
    // An unknown age counts as a minor: no headshot is fetched for them and no print of them is ever made.
    if (!birthDate || isUnder18(birthDate, now)) continue;
    filesByName.set(name.toLowerCase(), file);
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

const FILE_HOSTS = new Set([COMMONS_HOST, "upload.wikimedia.org", "thumb.wikimedia.org"]);

/** Commons answers a file path with redirects to its upload host. Each hop is followed by hand and only to a Wikimedia file host over https. */
export async function fetchCommonsFile(url: string, fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<Response | null> {
  let next = url;
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetcher(next, {
      headers: { "User-Agent": HOME_USER_AGENT },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "manual",
      signal: AbortSignal.timeout(HEADSHOT_TIMEOUT_MS),
    });
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    if (!location) return null;
    const target = new URL(location, next);
    if (target.protocol !== "https:" || !FILE_HOSTS.has(target.hostname)) return null;
    next = target.href;
  }
  return null;
}

/** One performer's picture as bytes: their remembered P18 file served by Commons at 400 pixels wide, with Home's User-Agent, no cookies, no
 * referrer and a short timeout. Null when the name has no remembered file or the fetch fails. */
export async function headshot(name: string, fetchBytes?: (url: string) => Promise<Uint8Array | null>): Promise<Uint8Array | null> {
  const file = filesByName.get(name.trim().toLowerCase());
  if (!file) return null;
  const url = `${COMMONS_FILE}${encodeURIComponent(file.replace(/ /g, "_"))}?width=500`;
  try {
    if (fetchBytes) return await fetchBytes(url);
    if (!tryConsume(`net:${COMMONS_HOST}`, PACE)) return null;
    const response = await fetchCommonsFile(url);
    if (!response || response.status !== 200) return null;
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    return null;
  }
}