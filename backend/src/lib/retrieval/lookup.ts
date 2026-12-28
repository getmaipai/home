// KS-02: lookup(), the federated search of DESIGN section 3. The model picks a
// `scope` on the existing `websearch` tool ("reference", "web", or neither);
// this module is the one place that turns that choice into work. No query
// classifier, no keyword rule, no fixed ladder (rule 1): the scope is the
// model's argument and nothing else decides it.
//
//   reference  tier K only (the household's offline library). Nothing leaves
//              the machine, so the web callback is never called.
//   web        the live web, plus tier K as a lead when it title-matches,
//              limited to the last month when the words name no year.
//   (omitted)  the search source mode decides (KS-MODE-01, sourceMode.ts):
//              `mix` (default) answers from the library when it has a result and
//              goes online only when it has none; `live` is the older "both,
//              labelled". `scope: web` is honoured in every mode.
//
// Every library row carries its kind, so it is never passed off as a web
// row. A minor's floor and the closed per-band source list live in the tier K
// reader (referenceReader.ts, minorFloor.ts); this module never reads a book
// itself, so there is no second path past them.
import type { PersonRow } from "@/types";
import type { AgeBand } from "@/lib/ageBand";
import { bumpReferenceCounter } from "@/lib/retrieval/referenceCounters";
import { lookupReference, type ReferenceLookup, type ReferenceReaderDeps } from "@/lib/retrieval/referenceReader";
import type { ReferenceRow } from "@/lib/retrieval/minorFloor";
import { effectiveMode, refuseWeb, dictionaryFallbackAllowed, wikimediaGate } from "@/lib/retrieval/sourceMode";
import { dictionaryLookup, headwordOf, WIKTIONARY_LABEL, type DictionaryDeps } from "@/lib/retrieval/dictionaryFallback";
import { lookupTypedSource, parseSearchKind, type TypedSourceDeps } from "@/lib/retrieval/typedSources";

export type SearchScope = "reference" | "web" | "both";

export function parseScope(raw: unknown): SearchScope {
  return raw === "reference" || raw === "web" ? raw : "both";
}

/** The proxy route a cited local page is served from (routes/reference.ts). */
export function referenceUrl(book: string, path: string): string {
  // The path is one URL segment (a slash inside it stays encoded), so the route has two plain params.
  return `/api/reference/${encodeURIComponent(book)}/${encodeURIComponent(path)}`;
}

export interface LookupRow {
  title: string;
  url: string | null;
  snippet: string | null;
  kind?: "reference";
  source_label?: string;
  licence?: string;
  snapshot_date?: string | null;
}

export interface LookupPage {
  url: string;
  title: string;
  text: string;
}

export interface LookupResultShape {
  text: string;
  rows: LookupRow[];
  pages?: LookupPage[];
}

const SNIPPET_MAX = 300;

export function referenceToLookupRow(row: ReferenceRow): LookupRow {
  const snippet = row.disambiguation ? `Several articles share this name: ${row.options.join("; ")}. None was chosen.` : row.lead.length > SNIPPET_MAX ? `${row.lead.slice(0, SNIPPET_MAX - 1).trimEnd()}...` : row.lead;
  return { title: row.title, url: referenceUrl(row.book, row.path), snippet, kind: "reference", source_label: row.sourceLabel, licence: row.licence, snapshot_date: row.snapshotDate };
}

function referenceToPage(row: ReferenceRow): LookupPage | null {
  if (row.disambiguation) return null;
  const facts = row.infobox.length > 0 ? `\n\n${row.infobox.map((r) => `${r.label}: ${r.value}`).join("\n")}` : "";
  return { url: referenceUrl(row.book, row.path), title: row.title, text: `${row.lead}${facts}` };
}

/** The "month" freshness window applies to a web search that names no year. */
export function webTimeRange(query: string, scope: SearchScope): "month" | undefined {
  if (scope !== "web") return undefined;
  return /\b(19|20)\d{2}\b/.test(query) ? undefined : "month";
}

export interface FederatedInput<R extends LookupResultShape> {
  query: string;
  band: AgeBand;
  scope: SearchScope;
  kind?: unknown;
  /** True in a temporary chat (a child's web side is offline there). */
  temporary?: boolean;
  /** The person asking, when the caller has them (SEARCH-RATING-04); otherwise the block viewer the search runs under. */
  actor?: PersonRow | null;
  /** Runs the live web side. `kMatched` tells it the library already answered,
   *  so the live Wikimedia fallback must stay quiet. */
  web: (ctx: { kMatched: boolean; timeRange: "month" | undefined }) => Promise<R>;
}

export interface FederatedDeps {
  reference?: ReferenceReaderDeps;
  lookupReference?: typeof lookupReference;
  dictionary?: DictionaryDeps;
  typedSources?: TypedSourceDeps;
  filterTyped?: (result: LookupResultShape, band: AgeBand, actor?: PersonRow | null) => LookupResultShape;
}

export async function federatedLookup<R extends LookupResultShape>(input: FederatedInput<R>, deps: FederatedDeps = {}): Promise<LookupResultShape> {
  bumpReferenceCounter(input.scope === "reference" ? "scope_reference" : input.scope === "web" ? "scope_web" : "scope_both", input.band);
  const reader = deps.lookupReference ?? lookupReference;
  const ref: ReferenceLookup = await reader({ query: input.query, band: input.band, ...(input.actor ? { actor: input.actor } : {}) }, deps.reference);
  const kRows = ref.rows.map(referenceToLookupRow);
  const kPages = ref.rows.map(referenceToPage).filter((p): p is LookupPage => p !== null);
  const kOnly = { text: ref.text, rows: kRows, ...(kPages.length > 0 ? { pages: kPages } : {}) };
  if (input.scope === "reference") return withDictionaryFallback(input, ref, kOnly, kRows, kPages, deps.dictionary);

  const kMatched = ref.rows.length > 0;
  const kind = parseSearchKind(input.kind);
  if (kind === "product") return webWithLibraryLead(input, ref, kOnly, kRows, kPages, kMatched);
  let typedTried = false;
  if (kind !== "general" && wikimediaGate(input.band) === "run") {
    typedTried = true;
    try {
      const typed = await lookupTypedSource(kind, input.query, { ...deps.typedSources, ...(input.actor ? { actor: input.actor } : {}) });
      if (typed && typed.rows.length > 0) {
        const filtered = deps.filterTyped ? deps.filterTyped(typed, input.band, input.actor) : typed;
        if (filtered.rows.length > 0) return kMatched ? { text: `${ref.text}\n\n${filtered.text}`, rows: [...kRows, ...filtered.rows], ...(kPages.length ? { pages: kPages } : {}) } : filtered;
      }
    } catch { /* typed sources are optional; the web side still gets its turn */ }
  }
  if (kind !== "general") return webWithLibraryLead(input, ref, kOnly, kRows, kPages, kMatched, typedTried, deps.filterTyped);
  const webMode = effectiveMode("web", input.band, input.temporary === true);
  if (webMode === "offline" || webMode === "closed") {
    // The household turned web search off: a policy refusal with the library's result, not a tool failure (rule 6).
    return { ...kOnly, text: `${ref.text}\n\n${refuseWeb(input.band, input.temporary === true)}` };
  }
  if (webMode === "mix" && input.scope === "both" && kMatched && !ref.loose) {
    // Library first: it answered, so an unscoped ask stays at home. `scope: web` still goes online.
    bumpReferenceCounter("mode_mix_library_hit", input.band);
    bumpReferenceCounter("k_lead", input.band);
    return kOnly;
  }
  if (kMatched) {
    bumpReferenceCounter("k_lead", input.band);
  }
  let web: R;
  try {
    web = await input.web({ kMatched, timeRange: webTimeRange(input.query, input.scope) });
  } catch (err) {
    // The library already answered: a web failure does not fail the answer.
    if (!kMatched) throw err;
    // For a web-scoped ask the model must learn the live side did not answer.
    return input.scope === "web" ? { ...kOnly, text: `${ref.text}\n\nThe live web search did not answer; the library copy above may be out of date.` } : kOnly;
  }
  if (!kMatched || (ref.loose && web.rows.length > 0)) return web;
  const { text: webText, rows: webRows, pages: webPages, ...rest } = web;
  const text = webRows.length > 0 || webText.trim().length > 0 ? `${ref.text}\n\nWeb results:\n${webText}` : ref.text;
  const pages = [...kPages, ...(webPages ?? [])];
  return { ...rest, text, rows: [...kRows, ...webRows], ...(pages.length > 0 ? { pages } : {}) };
}

async function webWithLibraryLead<R extends LookupResultShape>(input: FederatedInput<R>, ref: ReferenceLookup, kOnly: LookupResultShape, kRows: LookupRow[], kPages: LookupPage[], kMatched: boolean, forceWeb = false, filter?: FederatedDeps["filterTyped"]): Promise<LookupResultShape> {
  const webMode = effectiveMode("web", input.band, input.temporary === true);
  if (webMode === "offline" || webMode === "closed") return { ...kOnly, text: `${ref.text}\n\n${refuseWeb(input.band, input.temporary === true)}` };
  if (webMode === "mix" && input.scope === "both" && kMatched && !forceWeb && !ref.loose) return kOnly;
  let web: R;
  try { web = await input.web({ kMatched, timeRange: webTimeRange(input.query, input.scope) }); }
  catch (err) { if (!kMatched) throw err; return { ...kOnly, text: `${ref.text}\n\nThe live web search did not answer; the library copy above may be out of date.` }; }
  const filtered = depsFilter(web, input, filter);
  if (!kMatched || (ref.loose && filtered.rows.length > 0)) return filtered;
  return { ...filtered, text: filtered.rows.length ? `${ref.text}\n\nWeb results:\n${filtered.text}` : ref.text, rows: [...kRows, ...filtered.rows], ...(kPages.length ? { pages: [...kPages, ...(filtered.pages ?? [])] } : {}) };
}

function depsFilter<R extends LookupResultShape>(result: R, input: FederatedInput<R>, filter?: FederatedDeps["filterTyped"]): LookupResultShape {
  return filter ? filter(result, input.band, input.actor) : result;
}

/** DEFINE-FALLBACK-01: a `scope: reference` ask for one word that the installed dictionary did not
 * answer may go to Wiktionary, when the household switched that on (sourceMode.ts holds the gate).
 * Any miss or failure returns the library's own result unchanged (rule 6). */
async function withDictionaryFallback(input: { query: string; band: AgeBand }, ref: ReferenceLookup, kOnly: LookupResultShape, kRows: LookupRow[], kPages: LookupPage[], deps?: DictionaryDeps): Promise<LookupResultShape> {
  const word = headwordOf(input.query);
  if (!word || !dictionaryFallbackAllowed(input.band)) return kOnly;
  if (ref.rows.some((row) => row.book.startsWith("wiktionary_"))) return kOnly;
  const entry = await dictionaryLookup(word, input.band, deps);
  if (!entry) return kOnly;
  const row: LookupRow = { title: entry.title, url: entry.url, snippet: entry.text.slice(0, SNIPPET_MAX), source_label: WIKTIONARY_LABEL, licence: "cc-by-sa-4.0", snapshot_date: null };
  const live = `${WIKTIONARY_LABEL}, ${entry.title}:\n${entry.text}`;
  return { text: ref.rows.length === 0 ? live : `${ref.text}\n\n${live}`, rows: [...kRows, row], pages: [...kPages, { url: entry.url, title: entry.title, text: entry.text }] };
}
