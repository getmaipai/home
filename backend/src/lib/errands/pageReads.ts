// TASK-03: a free-form task may read real web pages through the hosted browser, read only. Two verbs (look, read);
// anything that would change a page (click, type, submit, download, sign in) is refused in plain words. Page text
// already passes the hidden-text filter and the untrusted envelope inside runBrowserTool. Caps are per task: 8 page
// reads and 200 KB of page text. An unattended task opens only addresses the person gave or the plan named, never one
// a page asked it to follow; the one extra source is the url field of a result this task's own search returned (never a snippet,
// a title or page text, and a page read never adds to that list). The log keeps host and path only (no query, no fragment).
import { audienceBand } from "@/lib/audience";
import { urlCarriesPrivateDetails } from "@/lib/fetchPrivacy";
import { householdPrivateDetails } from "@/lib/householdPrivateDetails";
import { browserAllowed, defaultBrowserHttp, runBrowserTool, type BrowserToolDeps } from "@/lib/stack/browserTool";
import type { PersonRow } from "@/types";

export const TASK_READ_VERBS = ["look", "read"] as const;
export const MAX_PAGE_READS = 8;
export const MAX_PAGE_BYTES = 200 * 1024;

export type PageRead = { step: number; at: string; where: string; verb: string; bytes: number; refused?: string };
export type PageReadRequest = { verb: string; url: string };
export type PageReadResult = { read: PageRead; found?: { title: string; url: string; text: string }; line: string };

export type PageReadDeps = {
  now?: () => Date;
  /** Test seam: the browser tool's own dependencies (http, audit). */
  browser?: BrowserToolDeps;
  configured?: () => boolean;
};

const URL_IN_TEXT = /https?:\/\/[^\s<>"')\]]+/gi;

/** Host plus path for the log and the task page. No scheme, query or fragment; null when not an http(s) address. */
export function displayWhere(raw: string): string | null {
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return null; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const path = parsed.pathname === "/" ? "" : parsed.pathname.slice(0, 80);
  return `${parsed.hostname.toLowerCase()}${path}`;
}

const normal = (raw: string): string | null => {
  let parsed: URL;
  try { parsed = new URL(raw.replace(/[.,;:!?]+$/, "")); } catch { return null; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  parsed.hash = "";
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/$/, "")}${parsed.search}`;
};

/** Every http(s) address written in these texts, normalized. */
export function namedAddresses(...texts: string[]): string[] {
  const out: string[] = [];
  for (const text of texts) for (const hit of text.match(URL_IN_TEXT) ?? []) { const n = normal(hit); if (n) out.push(n); }
  return out;
}

/** The exact hostname, lower case, with one leading "www." dropped. No suffix guessing. */
const bareHost = (host: string): string => host.toLowerCase().replace(/^www\./, "");

/** The Stack reports the final address after redirects as `address` (stack browserSessions.ts goto return, and extract and snapshot). */
const reportedAddress = (body: unknown): string | null => {
  const value = typeof body === "object" && body !== null ? (body as Record<string, unknown>).address : null;
  return typeof value === "string" && normal(value) !== null ? value : null;
};

export function readTotals(reads: readonly PageRead[]): { count: number; bytes: number } {
  const done = reads.filter((item) => !item.refused);
  return { count: done.length, bytes: done.reduce((sum, item) => sum + item.bytes, 0) };
}

export async function runTaskPageRead({ person, taskId, step, goal, plan, reads, request, searched = [], deps = {} }: {
  person: Pick<PersonRow, "id" | "role" | "controls">;
  taskId: string;
  step: number;
  goal: string;
  plan: readonly string[];
  reads: readonly PageRead[];
  request: PageReadRequest;
  /** Addresses from the url field of this task's own search results. Never text from a page, a snippet or a title. */
  searched?: readonly string[];
  deps?: PageReadDeps;
}): Promise<PageReadResult> {
  const at = (deps.now?.() ?? new Date()).toISOString();
  const where = displayWhere(request.url) ?? "(not a web address)";
  const refuse = (line: string): PageReadResult => ({ read: { step, at, where, verb: request.verb, bytes: 0, refused: line }, line });

  if (!(TASK_READ_VERBS as readonly string[]).includes(request.verb)) {
    return refuse("A task can only look at and read pages. It cannot click, type, submit, download or sign in, so that step was not done.");
  }
  if (displayWhere(request.url) === null) return refuse("A task reads only http or https addresses.");
  const band = audienceBand(person);
  if (!browserAllowed({ actor: { role: person.role }, band, surfaceClass: "written", spoken: false, bare: false }, { configured: deps.configured ?? (() => true) })) {
    return refuse("Page reading is not on for this profile.");
  }
  const wanted = normal(request.url);
  const fromSearch = wanted !== null && searched.map(normal).includes(wanted) && !namedAddresses(goal, ...plan).includes(wanted);
  if (wanted === null || !(fromSearch || namedAddresses(goal, ...plan).includes(wanted))) {
    return refuse("That address was not in the request, the plan or this task's own search, so the task did not open it.");
  }
  const parsedWanted = new URL(request.url);
  if (parsedWanted.username || parsedWanted.password || urlCarriesPrivateDetails(request.url, householdPrivateDetails(), [goal, ...plan])) {
    return refuse("That address carries private details, so the task did not open it.");
  }
  const totals = readTotals(reads);
  if (totals.count >= MAX_PAGE_READS) return refuse(`This task already read ${MAX_PAGE_READS} pages, which is its limit.`);
  if (totals.bytes >= MAX_PAGE_BYTES) return refuse("This task already read its limit of page text.");

  const conversationId = `task:${taskId}`;
  const actor = { id: person.id, role: person.role };
  const browser: BrowserToolDeps = { markTaint: () => undefined, ...(deps.browser ?? {}) };
  // An address that came from a search may not land anywhere else. The goto response and the page read must each report
  // the final `address`, and it must be on the list or on the result's own site; a missing or unreadable one is refused.
  const landed = { goto: null as string | null | undefined, read: null as string | null | undefined };
  if (fromSearch) {
    const inner = browser.http ?? defaultBrowserHttp();
    browser.http = async (req) => {
      const res = await inner(req);
      if (req.path.endsWith("/goto")) landed.goto = reportedAddress(res.body);
      else if (req.path.endsWith("/extract") || req.path.endsWith("/snapshot")) landed.read = reportedAddress(res.body);
      return res;
    };
  }
  const movedOff = (): boolean => {
    const host = bareHost(new URL(request.url).hostname);
    const listed = new Set(searched.map(normal).filter((item): item is string => item !== null));
    return [landed.goto, landed.read].some((address) => address == null || !(listed.has(normal(address) ?? "") || bareHost(new URL(address).hostname) === host));
  };
  const landedPrivate = (): boolean => [landed.goto, landed.read].some((address) => address != null && urlCarriesPrivateDetails(address, householdPrivateDetails(), [goal, ...plan]));
  const base = { actor, band, conversationId, deps: browser };
  let text = "";
  try {
    const opened = await runBrowserTool({ ...base, args: { action: "open", url: request.url }, callId: `${taskId}-open` });
    if (opened.outcome.status !== "succeeded") return refuse(opened.outcome.userMessage ?? "The page did not open.");
    const got = await runBrowserTool({ ...base, args: { action: request.verb }, callId: `${taskId}-${request.verb}` });
    if (got.outcome.status !== "succeeded") return refuse(got.outcome.userMessage ?? "The page could not be read.");
    text = got.outcome.result?.reply?.text ?? "";
    if (fromSearch && movedOff()) return refuse("That page moved to an address the search did not return, or did not say where it ended, so the task did not read it.");
    if (fromSearch && landedPrivate()) return refuse("That page ended on an address with private details, so the task did not read it.");
  } finally {
    await runBrowserTool({ ...base, args: { action: "close" }, callId: `${taskId}-close` }).catch(() => undefined);
  }
  const room = MAX_PAGE_BYTES - totals.bytes;
  const kept = Buffer.from(text).subarray(0, room).toString("utf8");
  const bytes = Buffer.byteLength(kept);
  return { read: { step, at, where, verb: request.verb, bytes }, found: { title: where, url: request.url, text: kept }, line: `Read ${where}` };
}
