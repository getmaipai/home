// YT-ACCOUNT-01: Home owns the encrypted credential record and delegates every
// provider operation to the Stack. This credential is deliberately never a
// media/playback input.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, people, videoAccountOutbox, videoAccountSync, videoAccountSyncState } from "@/db/schema";
import { mayHaveExternalCredential } from "@/lib/codingAccounts";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { forwardToStack, StackChoicesError } from "@/lib/stackChoicesForward";
import { nextHlc } from "@/lib/hlc";
import { newLinkedAccountId } from "@/lib/id";
import { revokeAccount } from "@/lib/accounts/store";
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import type { PersonRow } from "@/types";

// The access token's lifetime stays inside the secret: the row's `expiresAt` means the grant itself has ended.
type TokenSecret = { access_token: string; refresh_token: string; access_expires_at: string };
type Flow = { deviceCode: string; userCode: string; verificationUrl: string; interval: number; nextPollAt: number; expiresAt: number };
type DeviceReply = { device_code: string; user_code: string; verification_url: string; interval: number; expires_in: number };
type PollReply = { status: "pending" | "slow_down" | "expired" | "denied" } | { status: "linked"; access_token: string; refresh_token: string; expires_in: number };
const flows = new Map<string, Flow>();
const SOURCE = "youtube-account";
const issueKey = (personId: string) => `grant-expired:${personId}`;
const NO_ACCOUNT = "There is no linked YouTube account. Start linking from your own profile and follow the TV code instructions.";

export class NoLinkInProgress extends Error {}

function ownRow(personId: string) {
  return db.select().from(linkedAccounts).where(and(eq(linkedAccounts.personId, personId), eq(linkedAccounts.provider, "youtube"))).get();
}
function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "The engine could not complete the YouTube request. Check that the Stack is running, then try again.";
}

export function youtubeAccountStatus(personId: string): { linked: boolean; status: "active" | "expired" | "not_linked" } {
  const row = ownRow(personId);
  if (!row || row.status === "revoked" || row.revokedAt) return { linked: false, status: "not_linked" };
  const expired = row.status === "expired";
  return { linked: !expired, status: expired ? "expired" : "active" };
}

/** The code and address a person still has to type in, for their own screen. Never the device code. */
export function pendingYouTubeLink(personId: string): { user_code: string; verification_url: string } | null {
  const flow = flows.get(personId);
  return flow && Date.now() < flow.expiresAt ? { user_code: flow.userCode, verification_url: flow.verificationUrl } : null;
}

export async function startYouTubeLink(personId: string): Promise<{ user_code: string; verification_url: string; interval: number }> {
  try {
    const answer = await forwardToStack("POST", "/stack/v1/youtube/account/device", {});
    const reply = answer.body as DeviceReply;
    if (!reply || typeof reply.device_code !== "string" || typeof reply.user_code !== "string" || typeof reply.verification_url !== "string" || !Number.isFinite(reply.interval) || !Number.isFinite(reply.expires_in)) {
      throw new Error("The Stack returned an incomplete YouTube device code. Check the Stack's YouTube account service, then try again.");
    }
    const interval = Math.max(3, reply.interval);
    flows.set(personId, { deviceCode: reply.device_code, userCode: reply.user_code, verificationUrl: reply.verification_url, interval, nextPollAt: Date.now() + interval * 1000, expiresAt: Date.now() + reply.expires_in * 1000 });
    return { user_code: reply.user_code, verification_url: reply.verification_url, interval };
  } catch (error) { throw new Error(errorText(error)); }
}

export async function pollYouTubeLink(personId: string): Promise<{ status: "pending" | "slow_down" | "expired" | "denied" | "linked" }> {
  const flow = flows.get(personId);
  if (!flow) throw new NoLinkInProgress("There is no YouTube link in progress. Start linking again from your own profile.");
  if (Date.now() >= flow.expiresAt) { flows.delete(personId); return { status: "expired" }; }
  if (Date.now() < flow.nextPollAt) return { status: "pending" };
  flow.nextPollAt = Date.now() + flow.interval * 1000; // before the call, so a second poll does not reach the Stack
  try {
    const result = await forwardToStack("POST", "/stack/v1/youtube/account/poll", { device_code: flow.deviceCode });
    const reply = result.body as PollReply;
    if (flows.get(personId) !== flow) {
      // Unlinked or started again while the Stack was answering: keep nothing, and give back any grant.
      if (reply?.status === "linked") await revokeGrant(reply.refresh_token);
      return { status: "expired" };
    }
    if (reply?.status === "pending") { flow.nextPollAt = Date.now() + flow.interval * 1000; return { status: "pending" }; }
    if (reply?.status === "slow_down") { flow.interval += 5; flow.nextPollAt = Date.now() + flow.interval * 1000; return { status: "slow_down" }; }
    flows.delete(personId);
    if (reply?.status === "expired" || reply?.status === "denied") return { status: reply.status };
    if (reply?.status !== "linked" || typeof reply.access_token !== "string" || typeof reply.refresh_token !== "string" || !Number.isFinite(reply.expires_in)) {
      throw new Error("The Stack returned an invalid YouTube link result. Check the Stack's YouTube account service, then try again.");
    }
    const at = new Date().toISOString();
    const values = { personId, provider: "youtube", account: "YouTube", label: null, auth: "oauth" as const, verbs: ["video_read" as const, "video_write" as const], grantedScopes: [], status: "active" as const, expiresAt: null, lastCheckedAt: at, secretEncrypted: encryptSecret(JSON.stringify({ access_token: reply.access_token, refresh_token: reply.refresh_token, access_expires_at: new Date(Date.now() + reply.expires_in * 1000).toISOString() } satisfies TokenSecret)), createdAt: at, revokedAt: null, provenance: "Linked by TV device code", hlc: nextHlc(), updatedAt: at };
    const existing = ownRow(personId);
    if (existing) db.update(linkedAccounts).set(values).where(eq(linkedAccounts.id, existing.id)).run();
    else db.insert(linkedAccounts).values({ id: newLinkedAccountId(), ...values }).run();
    resolveIssue(SOURCE, issueKey(personId));
    return { status: "linked" };
  } catch (error) { throw new Error(errorText(error)); }
}

async function revokeGrant(token: string): Promise<boolean> {
  try { await forwardToStack("POST", "/stack/v1/youtube/account/revoke", { token }); return true; }
  catch { return false; }
}

/** Wipes the stored link at once and asks the Stack to revoke it. The promise is false when the revoke did not go through.
 * The wipe is synchronous, so person deletion can run it inside its transaction. */
export function forgetYouTubeAccount(personId: string): Promise<boolean> {
  flows.delete(personId);
  // YT-SYNC-01: sync state and unsent changes belong to this link, so a push never reaches a different account.
  db.delete(videoAccountOutbox).where(eq(videoAccountOutbox.personId, personId)).run();
  db.delete(videoAccountSyncState).where(eq(videoAccountSyncState.personId, personId)).run();
  db.delete(videoAccountSync).where(eq(videoAccountSync.personId, personId)).run();
  const row = ownRow(personId);
  let token = "";
  if (row && row.status !== "revoked" && !row.revokedAt) {
    try {
      const secret = JSON.parse(decryptSecret(row.secretEncrypted)) as TokenSecret;
      token = secret.refresh_token || secret.access_token;
    } catch { /* an unreadable secret is still wiped */ }
    revokeAccount(personId, row.id);
  }
  resolveIssue(SOURCE, issueKey(personId));
  const revoked = token ? revokeGrant(token) : Promise.resolve(true);
  trackBackgroundWork(revoked);
  return revoked;
}

export async function markYouTubeAccountExpired(personId: string): Promise<void> {
  const row = ownRow(personId);
  if (!row || row.status !== "active" || row.revokedAt) return;
  const at = new Date().toISOString();
  db.update(linkedAccounts).set({ status: "expired", expiresAt: at, lastCheckedAt: at, updatedAt: at, hlc: nextHlc() }).where(eq(linkedAccounts.id, row.id)).run();
  await raiseIssue({ source: SOURCE, key: issueKey(personId), severity: "error", title: "YouTube account needs to be linked again", detail: "The YouTube account grant expired. Open your profile's YouTube account settings and link it again with a TV device code." });
}

/** Server-only credential accessor. No playback code calls this helper. */
export async function getYouTubeAccessToken(personId: string): Promise<string | null> {
  const person = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!person || person.deletedAt || !person.enabled || person.memorializedAt || !mayHaveExternalCredential(person)) return null;
  const row = ownRow(personId);
  if (!row || row.status !== "active" || row.revokedAt) return null;
  const unchanged = and(eq(linkedAccounts.id, row.id), isNull(linkedAccounts.revokedAt), eq(linkedAccounts.secretEncrypted, row.secretEncrypted));
  let secret: TokenSecret;
  try { secret = JSON.parse(decryptSecret(row.secretEncrypted)) as TokenSecret; } catch { return null; }
  if (Date.parse(secret.access_expires_at) - Date.now() > 60_000) return secret.access_token;
  try {
    const answer = await forwardToStack("POST", "/stack/v1/youtube/account/refresh", { refresh_token: secret.refresh_token });
    const result = answer.body as { access_token?: unknown; expires_in?: unknown };
    if (typeof result?.access_token !== "string" || typeof result.expires_in !== "number") throw new Error("The Stack returned an invalid YouTube refresh result. Check the Stack's YouTube account service, then try again.");
    const at = new Date().toISOString();
    const saved = db.update(linkedAccounts).set({ secretEncrypted: encryptSecret(JSON.stringify({ ...secret, access_token: result.access_token, access_expires_at: new Date(Date.now() + result.expires_in * 1000).toISOString() } satisfies TokenSecret)), lastCheckedAt: at, updatedAt: at, hlc: nextHlc() }).where(unchanged).returning({ id: linkedAccounts.id }).all();
    if (saved.length === 0) return null;
    resolveIssue(SOURCE, issueKey(personId));
    return result.access_token;
  } catch (error) {
    if (error instanceof StackChoicesError && error.code === "expired") {
      const at = new Date().toISOString();
      const marked = db.update(linkedAccounts).set({ status: "expired", expiresAt: at, lastCheckedAt: at, updatedAt: at, hlc: nextHlc() }).where(unchanged).returning({ id: linkedAccounts.id }).all();
      if (marked.length === 0) return null;
      await raiseIssue({ source: SOURCE, key: issueKey(personId), severity: "error", title: "YouTube account needs to be linked again", detail: "The YouTube account grant expired. Open your profile's YouTube account settings and link it again with a TV device code." });
    }
    return null;
  }
}

export function __resetYouTubeFlowsForTests(): void { flows.clear(); }
