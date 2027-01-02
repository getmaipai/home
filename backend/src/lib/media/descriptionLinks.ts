// YT-LINKS-01: public web links named in a video description. Only adults get them; everyone else sees [].
import type { PersonRow } from "@/types";
import { audienceBand, isAdultBand } from "@/lib/audience";

const DROP_PARAMS = new Set(["fbclid", "gclid", "si", "ref"]);
const LOCAL_SUFFIXES = [".local", ".lan", ".internal", ".home"];
const TRAILING_PUNCTUATION = /[.,;:!?)"'`\]}>]+$/g;
const IP_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** Keeps only http(s), public-looking hosts, drops tracking params, dedupes by final url, at most 20. */
export function descriptionLinks(person: PersonRow, description: string): Array<{ label: string; url: string }> {
  if (!isAdultBand(audienceBand(person))) return [];
  const seen = new Set<string>();
  const out: Array<{ label: string; url: string }> = [];
  for (const raw of description.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []) {
    const token = raw.replace(TRAILING_PUNCTUATION, "");
    if (!token || seen.has(token)) continue;
    let url: URL;
    try { url = new URL(token); } catch { continue; }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    if (url.username || url.password) continue;
    const host = url.hostname.toLowerCase();
    if (IP_LITERAL.test(host) || host === "localhost") continue;
    if (!host.includes(".")) continue;
    if (LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) continue;
    // Tracking params go; the rest keep their written order.
    const kept = [...url.searchParams].filter(([key]) => !DROP_PARAMS.has(key) && !(key.startsWith("utm_") && key.length > 4));
    url.search = kept.length ? kept.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&") : "";
    const finalUrl = url.toString();
    if (seen.has(finalUrl)) continue;
    seen.add(finalUrl);
    const label = `${host.replace(/^www\./, "")}${url.pathname.replace(/\/$/, "")}`;
    out.push({ label, url: finalUrl });
    if (out.length >= 20) break;
  }
  return out;
}