// MAIL-ANALYZE-02 part B: unsubscribe planning from the List-Unsubscribe
// header alone. One-click (RFC 8058) and mailto targets become plan items that
// need approval; an in-body link is never an input, and a scam is never
// unsubscribed, it is reported and deleted by the organize plan.

import { approvedItems, planHash, type PlanApproval } from "./mailPlan";
import { checkAddress } from "./mailSession";
import { guardedFetch, type DnsLookup } from "@maipai/core/src/ssrfGuard";

/** Body posted to a one-click target; also the value List-Unsubscribe-Post carries. */
const ONE_CLICK_BODY = "List-Unsubscribe=One-Click";

/** Timeout for the one-click POST, so a stalled host cannot hold the plan open. */
const ONE_CLICK_TIMEOUT_MS = 20_000;

/** Parsed List-Unsubscribe header. Only https and mailto targets survive. */
export interface ParsedListUnsubscribe {
  /** https: targets, in header order. */
  https: string[];
  /** mailto: targets, in header order. */
  mailto: string[];
  /** True only when List-Unsubscribe-Post asks for One-Click and an https target exists. */
  oneClick: boolean;
}

/** A message the analysis already categorized, as input to unsubscribe planning. */
export interface UnsubscribeCandidate {
  id: string;
  address: string;
  category: string;
  /** Raw List-Unsubscribe header value, if the message carried one. */
  listUnsubscribe?: string;
  /** Raw List-Unsubscribe-Post header value, if the message carried one. */
  listUnsubscribePost?: string;
  dkim: "pass" | "fail" | "none";
}

/** One approved unsubscribe action, or the reason no action applies. */
export interface UnsubscribeItem {
  id: string;
  /** Sender address, lowercased. */
  sender: string;
  method: "one_click" | "mailto" | "none" | "report_delete";
  target?: string;
  /** A request already sent cannot be taken back. */
  cannotUndo: true;
}

/** A full unsubscribe plan; the hash binds every item so approval cannot drift. */
export interface UnsubscribePlan {
  items: UnsubscribeItem[];
  hash: string;
}

/** Side effects the caller provides, so tests can record calls and failures. */
export interface UnsubscribeDeps {
  postOneClick(url: string, body: string): Promise<void>;
  sendUnsubscribeMail(to: string, subject: string): Promise<void>;
}

/** Result of applying a plan: ids that ran and ids that were refused, with reasons. */
export interface UnsubscribeApplyResult {
  done: string[];
  refused: { id: string; reason: string }[];
}

/** Categories that mean bulk mail and are worth unsubscribing from. */
const BULK_CATEGORIES = new Set(["promo", "social"]);

/**
 * Reads the List-Unsubscribe header. Targets are the angle-bracket items; any
 * other scheme (http, ftp, javascript) is dropped. oneClick needs the post
 * header plus at least one https target.
 */
export function parseListUnsubscribe(
  header: string | undefined,
  post: string | undefined,
): ParsedListUnsubscribe {
  const https: string[] = [];
  const mailto: string[] = [];
  if (header !== undefined) {
    const bracket = /<([^<>]*)>/g;
    for (const match of header.matchAll(bracket)) {
      const raw = match[1]!.trim();
      if (raw === "") continue;
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        continue; // not an absolute URL, so not a usable target
      }
      if (url.protocol === "https:") https.push(raw);
      else if (url.protocol === "mailto:") mailto.push(raw);
    }
  }
  const oneClick = post?.trim() === ONE_CLICK_BODY && https.length > 0;
  return { https, mailto, oneClick };
}

/** One item per sender address (lowercase, first candidate wins). */
export function planUnsubscribe(candidates: readonly UnsubscribeCandidate[]): UnsubscribePlan {
  const items: UnsubscribeItem[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const address = candidate.address.trim().toLowerCase();
    if (address === "" || seen.has(address)) continue;
    seen.add(address);
    // A scam gets reported and deleted, never unsubscribed.
    if (candidate.category === "scam") {
      items.push({ id: candidate.id, sender: address, method: "report_delete", cannotUndo: true });
      continue;
    }
    const parsed = parseListUnsubscribe(candidate.listUnsubscribe, candidate.listUnsubscribePost);
    const bulk = BULK_CATEGORIES.has(candidate.category);
    if (!bulk && candidate.listUnsubscribe === undefined) continue; // not bulk mail, leave it alone
    let method: UnsubscribeItem["method"] = "none";
    let target: string | undefined;
    if (parsed.oneClick && candidate.dkim === "pass") {
      method = "one_click";
      target = parsed.https[0];
    } else if (parsed.mailto.length > 0) {
      method = "mailto";
      target = parsed.mailto[0];
    }
    items.push(
      target === undefined
        ? { id: candidate.id, sender: address, method, cannotUndo: true }
        : { id: candidate.id, sender: address, method, target, cannotUndo: true },
    );
  }
  return { items, hash: planHash("unsubscribe", items) };
}

/** True for an IPv4 literal in a private, loopback or link-local range. */
function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (octets.some((n) => Number.isNaN(n) || n > 255)) return false;
  const [a, b] = octets as [number, number, number, number];
  if (a === 10) return true; // 10/8
  if (a === 127) return true; // 127/8 loopback
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 169 && b === 254) return true; // 169.254/16 link-local
  return false;
}

/** True for an IPv6 literal in loopback, unique-local or link-local space. */
function isPrivateIpv6(host: string): boolean {
  const v6 = host.replace(/^\[(.*)\]$/, "$1");
  if (!v6.includes(":")) return false;
  if (v6 === "::1") return true; // loopback
  const group = v6.split(":")[0]!;
  if (!/^[0-9a-f]{1,4}$/.test(group)) return false;
  const head = parseInt(group, 16);
  if ((head & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((head & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  return false;
}

/** True when the target host is localhost, a .local/.internal name or a private IP literal. */
function isPrivateHost(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  return isPrivateIpv4(host) || isPrivateIpv6(host);
}

/** The whole body of every unsubscribe mail: nothing from the list's own header goes in it. */
export const UNSUBSCRIBE_MAIL_BODY = "Please unsubscribe this address from your mailing list.";

/** Splits a mailto target into a bare address and a one-line subject (default "unsubscribe"). The approval card shows both. */
export function readMailto(target: string): { to: string; subject: string } {
  const url = new URL(target);
  const rawTo = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  const subject = url.searchParams.get("subject")?.replace(/[\r\n\0]+/g, " ").trim() || "unsubscribe";
  return { to: rawTo, subject };
}

/**
 * Runs the approved items. The approval hash is checked first, so a changed
 * plan throws before anything runs. One-click requests to a private network are
 * refused rather than sent; mailto addresses are validated before sending. A
 * failing side effect refuses the item with generic text, never server output.
 * The none and report_delete items do nothing here; the organize plan deletes.
 */
export async function applyUnsubscribePlan(
  plan: UnsubscribePlan,
  approval: PlanApproval,
  deps: UnsubscribeDeps,
): Promise<UnsubscribeApplyResult> {
  const items = approvedItems("unsubscribe", plan.items, approval);
  const done: string[] = [];
  const refused: { id: string; reason: string }[] = [];
  for (const item of items) {
    if (item.method === "one_click") {
      if (item.target === undefined) continue;
      let privateTarget = false;
      try {
        const url = new URL(item.target);
        privateTarget = url.protocol !== "https:" || url.username !== "" || url.password !== "" || isPrivateHost(url);
      } catch {
        privateTarget = true;
      }
      if (privateTarget) {
        refused.push({ id: item.id, reason: "that address is on a private network" });
        continue;
      }
      try {
        await deps.postOneClick(item.target, ONE_CLICK_BODY);
        done.push(item.id);
      } catch {
        refused.push({ id: item.id, reason: "that sender did not accept the request" });
      }
      continue;
    }
    if (item.method === "mailto") {
      if (item.target === undefined) continue;
      let to = "";
      let subject = "unsubscribe";
      try {
        ({ to, subject } = readMailto(item.target));
        checkAddress(to);
      } catch {
        refused.push({ id: item.id, reason: "that unsubscribe address is not valid" });
        continue;
      }
      try {
        await deps.sendUnsubscribeMail(to, subject);
        done.push(item.id);
      } catch (err) {
        const reason = err instanceof Error && ["mail_send is not permitted", "address is not on the send list", "mail_send unavailable", "mail_send policy did not permit this request"].includes(err.message)
          ? err.message
          : "that sender did not accept the request";
        refused.push({ id: item.id, reason });
      }
    }
  }
  return { done, refused };
}

/**
 * Posts the one-click body with plain form encoding. Redirects are not
 * followed, no credentials are sent, and a non-2xx status throws short text
 * with no server body in it.
 */
export async function defaultPostOneClick(url: string, body: string, dnsLookup?: DnsLookup): Promise<void> {
  const res = await guardedFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "MaiPai-Home",
    },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(ONE_CLICK_TIMEOUT_MS),
    maxRedirects: 0,
  }, dnsLookup);
  if (!res.ok) {
    throw new Error(`one-click POST failed with status ${res.status}`);
  }
}
