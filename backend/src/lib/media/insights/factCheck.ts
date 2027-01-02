// Fact checking for any media item: the local model pulls checkable claims out of the transcript, each claim gets one
// web search, and the verdict rests only on the snippets those pages returned. Tell more answers a follow-up the same way.
import type { PersonRow } from "@/types";
import { audienceBand, isAdultBand } from "@/lib/audience";
import { minorQueryHit } from "@/lib/retrieval/minorQueryCheck";
import * as packageHost from "@/lib/packageHost";
import { generated, parseJson, safe } from "./generate";

type Cue = { start_s: number; end_s: number; text: string };
type Verdict = "supported" | "disputed" | "could not verify";
type SourceLink = { title: string; url: string };
type KeptRow = SourceLink & { snippet: string };
type Row = { title: string; url: string | null; snippet: string | null };

const VERDICTS: Verdict[] = ["supported", "disputed", "could not verify"];

/** A row counts only with a public http(s) link: no credentials, no IP literal, no localhost, no dotless or .local host. */
function publicRow(row: Row): KeptRow | null {
  if (!row.url) return null;
  let url: URL;
  try { url = new URL(row.url); } catch { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".")) return null;
  if (host === "localhost" || host.endsWith(".local")) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  if (host.includes(":")) return null;
  return { title: row.title, url: row.url, snippet: row.snippet ?? "" };
}

async function searchRows(person: PersonRow, query: string): Promise<Row[]> {
  // Fails closed: adults only, and the same personal-detail check chat search runs. Nothing is sent on either.
  const band = audienceBand(person);
  if (!isAdultBand(band) || minorQueryHit(query, band)) return [];
  const result = await packageHost.searchPickedWebSources({
    args: { query, read_page: false },
    band: audienceBand(person),
    role: person.role,
    spoken: false,
    temporary: false,
    searxOpts: { speakerBand: audienceBand(person), actor: person },
  });
  return Array.isArray(result?.rows) ? result.rows : [];
}

const numberList = (value: unknown): number[] => Array.isArray(value) ? value.filter((item): item is number => Number.isInteger(item)) : [];
const linksOf = (rows: KeptRow[]): SourceLink[] => rows.map(({ title, url }) => ({ title, url }));
const snippetBlock = (rows: KeptRow[]): string => rows.map((row, index) => `${index + 1}. ${row.title}\n${row.snippet}`).join("\n");

/** Each claim in the item gets a verdict and the public links behind it. Claims with no usable page stay unverified. */
export async function factCheck(input: { person: PersonRow; source: { title: string; duration: number; cues: Cue[] } }): Promise<Array<{ seconds: number; claim: string; verdict: Verdict; sources: SourceLink[] }>> {
  const { person, source } = input;
  if (!isAdultBand(audienceBand(person))) return [];
  const transcript = source.cues.map((cue) => `[${cue.start_s}-${cue.end_s}] ${cue.text}`).join("\n");
  const claimText = await generated(person, "Pull at most 5 checkable factual claims from this media item, never opinions. Return JSON {claims: [{seconds, text}]}.", `Title: ${source.title}\nDuration seconds: ${source.duration}\n\n${transcript}`, 500);
  if (!claimText) return [];
  let claims: Array<{ seconds: number; text: string }> = [];
  try {
    const parsed = parseJson(claimText) as { claims?: unknown };
    if (Array.isArray(parsed.claims)) {
      claims = parsed.claims
        .filter((claim): claim is { seconds: number; text: string } => !!claim && typeof claim === "object" && Number.isFinite((claim as { seconds?: unknown }).seconds) && typeof (claim as { text?: unknown }).text === "string" && safe(person, (claim as { text: string }).text))
        .slice(0, 5);
    }
  } catch { return []; }
  const out: Array<{ seconds: number; claim: string; verdict: Verdict; sources: SourceLink[] }> = [];
  for (const claim of claims) {
    const rows = (await searchRows(person, claim.text)).map(publicRow).filter((row): row is KeptRow => !!row);
    if (!rows.length) {
      out.push({ seconds: claim.seconds, claim: claim.text, verdict: "could not verify", sources: [] });
      continue;
    }
    const verdictText = await generated(person, "Judge this claim using only the numbered snippets. Return JSON {verdict, sources: [1-based snippet numbers]}. Verdict is supported, disputed or could not verify.", `Claim: ${claim.text}\n\nSnippets:\n${snippetBlock(rows)}`, 300);
    let verdict: Verdict = "could not verify";
    let picked: SourceLink[] = [];
    if (verdictText) {
      try {
        const parsed = parseJson(verdictText) as { verdict?: unknown; sources?: unknown };
        if (typeof parsed.verdict === "string" && (VERDICTS as string[]).includes(parsed.verdict) && safe(person, parsed.verdict)) verdict = parsed.verdict as Verdict;
        picked = linksOf(numberList(parsed.sources).map((number) => rows[number - 1]).filter((row): row is KeptRow => !!row));
      } catch { /* keep the default */ }
    }
    if ((verdict === "supported" || verdict === "disputed") && !picked.length) verdict = "could not verify";
    out.push({ seconds: claim.seconds, claim: claim.text, verdict, sources: picked });
  }
  return out;
}

/** A follow-up answer built only from searched pages. Null when nothing was found or no page backed the answer. */
export async function tellMore(input: { person: PersonRow; subject: string }): Promise<{ text: string; sources: SourceLink[] } | null> {
  const { person, subject } = input;
  const rows = (await searchRows(person, subject)).map(publicRow).filter((row): row is KeptRow => !!row);
  if (!rows.length) return null;
  const answerText = await generated(person, "Answer the question using only the numbered snippets. Return JSON {answer, sources: [1-based snippet numbers]}.", `Question: ${subject}\n\nSnippets:\n${snippetBlock(rows)}`, 400);
  if (!answerText) return null;
  let answer = "";
  let picked: SourceLink[] = [];
  try {
    const parsed = parseJson(answerText) as { answer?: unknown; sources?: unknown };
    if (typeof parsed.answer === "string" && parsed.answer.trim() && safe(person, parsed.answer)) answer = parsed.answer.trim();
    picked = linksOf(numberList(parsed.sources).map((number) => rows[number - 1]).filter((row): row is KeptRow => !!row));
  } catch { /* fall through to null */ }
  if (!answer || !picked.length) return null;
  return { text: answer, sources: picked };
}
