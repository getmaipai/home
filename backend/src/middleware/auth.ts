import { createMiddleware } from "hono/factory";
import { getCookie } from "hono/cookie";
import type { Context } from "hono";
import { eq, gt, and, isNull, lt, or } from "drizzle-orm";
import { db } from "@/db";
import { sessions, people, deviceTokens } from "@/db/schema";
import { hashSessionToken } from "@/lib/session";
import { revokeProofsForPerson, revokeProofsForSession } from "@/lib/adultLock";
import { resolveDeviceToken, hashDeviceToken } from "@/lib/deviceTokens";
import { mayHoldMediaOffline } from "@/lib/devices";
import { mediaBandOf } from "@/lib/media/band";
import { resolveApiKeyOutcome, keyOriginOf, API_KEY_REFUSAL, type ApiKeyOutcome, type ApiKeyScope } from "@/lib/apiKeys";
import { getClientIp } from "@/lib/secretThrottle";
import { TRUST_PROXY } from "@/lib/trustProxy";
import { personIsGranted } from "@/lib/grants";
import { getDeviceById, type DeviceKind } from "@/lib/devices";
import { robotsEnabled, ROBOTS_OFF_MESSAGE } from "@/lib/robots";
import { Person } from "@maipai/spec/gen/ts/person.js";
import type { AppEnv, PersonRow } from "@/types";

// Adapted from the legacy hub's middleware/auth.ts (principle 8): the
// session cache, the CSRF origin check on top of SameSite=Strict, and the
// role-gated middleware shape all carry over. `role` replaces the legacy
// `admin`-boolean check with the full role ladder (4.2).

const SESSION_CACHE_TTL_MS = 10_000;
const SESSION_CACHE_MAX = 500;
interface CachedAuth {
  person: PersonRow;
  sessionExpiresAt: number;
  cachedAt: number;
}
const sessionCache = new Map<string, CachedAuth>();

export function invalidateSessionCache(token: string): void {
  sessionCache.delete(hashSessionToken(token));
  // ADULT-LOCK-02: signing out (or any session ending) takes the Adult lock's proofs for that session with it.
  revokeProofsForSession(hashSessionToken(token));
}

/** Test-only: sessionCache is module-local state with no other reset
 * hook, same pattern as secretThrottle.ts's __resetThrottleForTests. */
export function __clearSessionCacheForTests(): void {
  sessionCache.clear();
}

// FACE-03: lib/devices.ts's deleteDevice() is the first real caller -
// deleting a device's `sessions` rows in the DB isn't enough on its own
// while this 10s in-memory cache could still hand back a cached hit for
// one of them, the same staleness gap this comment already describes
// for the `enabled` flag below. Person deletion and role changes invalidate
// the same cache when their routes update a profile.
export function invalidateSessionCacheForPerson(personId: string): void {
  // ADULT-LOCK-02: a role or age change, a changed secret, a disabled profile: the person's unlock proofs end with the cached sessions.
  revokeProofsForPerson(personId);
  for (const [key, entry] of sessionCache) {
    if (entry.person.id === personId) sessionCache.delete(key);
  }
}

// A code review (2026-09-04) found this never excluded a soft-deleted
// person, unlike /api/auth/profiles and GET /api/people, which both
// filter deletedAt: a deleted person's existing session would keep
// authenticating for up to 7 days, and a deleted person's PIN/password
// would keep signing them in fresh via /verify-secret. No route in this
// personLifecycle.ts soft-deletes people, and the read path enforces it.
// The 10s cache
// TTL still bounds how fast a DB-side deletion propagates to an
// already-cached session, the same staleness window profile edits have.
//
// Step 7: `enabled: false` excluded the same way - "disabled-but-present"
// is meaningless if a disabled person's existing session keeps working
// for up to 7 more days. Every route that flips enabled to false also
// calls invalidateSessionCacheForPerson() so the 10s cache above isn't
// the only thing standing between a disable and it taking effect.
export function resolveSession(token: string): PersonRow | null {
  const tokenHash = hashSessionToken(token);

  const cached = sessionCache.get(tokenHash);
  if (cached && Date.now() - cached.cachedAt <= SESSION_CACHE_TTL_MS) {
    if (cached.sessionExpiresAt < Date.now()) {
      sessionCache.delete(tokenHash);
      return null;
    }
    return cached.person;
  }
  if (cached) sessionCache.delete(tokenHash);

  const now = new Date().toISOString();
  const session = db
    .select({ personId: sessions.personId, expiresAt: sessions.expiresAt })
    .from(sessions)
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .get();

  if (!session) return null;

  const person = db
    .select()
    .from(people)
    .where(and(eq(people.id, session.personId), isNull(people.deletedAt), eq(people.enabled, true)))
    .get();

  if (person) {
    if (sessionCache.size >= SESSION_CACHE_MAX) {
      const oldest = sessionCache.keys().next().value;
      if (oldest !== undefined) sessionCache.delete(oldest);
    }
    sessionCache.set(tokenHash, {
      person,
      sessionExpiresAt: new Date(session.expiresAt).getTime(),
      cachedAt: Date.now(),
    });
  }

  return person ?? null;
}

// FACE-03: a session's deviceId is set once at issue time (lib/session.ts's
// issueSession()) and never changes, so unlike the person row above it
// needs no cache of its own - requireDeviceSession() is the only caller,
// and it's not a hot path the way requireAuth's per-request person lookup
// is. Deliberately a plain query, not folded into resolveSession()'s
// CachedAuth shape: every existing resolveSession() caller (requireAuth,
// requireRole, requireRoleOrGrant) only ever needs the person, and
// widening that shared cache entry risks a stale deviceId surviving a
// deleteDevice() that only calls invalidateSessionCacheForPerson (keyed
// by person, not by session) if the same person ever holds two devices'
// sessions - simplest correct fix, no cache invalidation ordering to get
// right.
export function resolveSessionDeviceId(token: string): string | null {
  const tokenHash = hashSessionToken(token);
  const row = db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.tokenHash, tokenHash)).get();
  return row?.deviceId ?? null;
}

/** A human browser session for routes that must not accept a paired device session. */
export function resolveHumanSession(token: string): PersonRow | null {
  const person = resolveSession(token);
  if (!person || resolveSessionDeviceId(token) !== null) return null;
  return person;
}

// CSRF defense-in-depth on top of the SameSite=Strict cookie: for
// state-changing methods, reject a request whose Origin host is not one we
// serve. Behind a TLS-terminating reverse proxy the browser's Origin
// carries the public host while our Host header carries the internal one,
// so a bare Host comparison would 403 every mutating request; accept the
// Origin if it matches Host, X-Forwarded-Host, or a configured
// APP_ORIGIN/PUBLIC_ORIGIN instead. X-Forwarded-Host is only trusted
// behind an actual reverse proxy (lib/trustProxy.ts): a code review
// (2026-09-04) found this used to accept it unconditionally, so on the
// default direct-exposed deployment an attacker could send a forged
// X-Forwarded-Host matching their own forged Origin and sail through.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
function crossSiteRejected(c: Context<AppEnv>): boolean {
  if (process.env.NODE_ENV === "development") return false;
  if (SAFE_METHODS.has(c.req.method)) return false;
  const origin = c.req.header("origin");
  if (!origin) return false;

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return true;
  }

  const allowed = new Set<string>();
  const host = c.req.header("host");
  if (host) allowed.add(host);
  if (TRUST_PROXY) {
    const forwarded = c.req.header("x-forwarded-host");
    if (forwarded) forwarded.split(",").forEach((h) => allowed.add(h.trim()));
  }
  const configured = process.env.APP_ORIGIN ?? process.env.PUBLIC_ORIGIN;
  if (configured) {
    try {
      allowed.add(new URL(configured).host);
    } catch {
      /* ignore malformed env */
    }
  }

  return !allowed.has(originHost);
}

/** The role ladder, high to low (4.2): owner, admin, adult, teen, child,
 * guest. Derived from the generated Person schema (one definition, one
 * place, CLAUDE.md principle 4) rather than re-literaled: a code review
 * (2026-09-04) found this file and spec/gen/ts/person.ts hand-maintaining
 * the identical enum in two places with nothing to catch drift. */
export const ROLE_LADDER = Person.shape.role.options;
export type Role = (typeof ROLE_LADDER)[number];

// ROBOT-ROUTES-01: a robot's session is a real cookie session for the person
// who paired it, so without a scope it could call every route that person
// can (/api/people, /api/settings, ...). Deny by default: a session tied to a
// `robot` device reaches only the routes a robot has a reason to call, and
// everything else, including any route added later, is 403. Method plus
// exact path, no prefix match, so a new sibling route is never admitted by
// accident. Other device kinds are not scoped here.
const ROBOT_SESSION_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ["POST", /^\/api\/turn\/?$/],
  ["POST", /^\/api\/turn\/stream\/?$/],
  ["POST", /^\/api\/turn\/[^/]+\/cancel\/?$/],
  ["POST", /^\/api\/stt\/transcribe\/?$/],
  ["GET", /^\/api\/devices\/me\/media-words\/?$/],
  ["POST", /^\/api\/devices\/me\/media-words\/?$/],
  ["POST", /^\/api\/music\/identify\/?$/],
  ["GET", /^\/api\/stt\/stream\/?$/],
  // DUPLEX-01: full-duplex voice. The turn runs on the robot surface with no speaker evidence, so it gets the
  // unknown-speaker result (child band, none of the pairing adult's memories).
  ["GET", /^\/api\/voice\/duplex\/?$/],
  ["GET", /^\/api\/devices\/me\/events\/?$/],
  ["GET", /^\/api\/devices\/me\/firmware-update(?:\/app\.bin)?\/?$/],
  ["POST", /^\/api\/tts\/?$/],
  ["PUT", /^\/api\/devices\/me\/state\/?$/],
  ["PUT", /^\/api\/devices\/me\/checkin\/?$/],
  ["POST", /^\/api\/devices\/me\/handling\/?$/],
  ["GET", /^\/api\/devices\/me\/assets\/?$/],
  ["GET", /^\/api\/devices\/me\/assets\/[^/]+\/?$/],
  ["GET", /^\/api\/devices\/me\/hub-endpoints\/?$/],
  // FOLLOWUP-01: the roster (age band and follow-up switch) the robot's follow-up window decides from.
  ["GET", /^\/api\/devices\/me\/people\/?$/],
  ["GET", /^\/api\/biometric-prints\/sync\/?$/],
  // LIVE-VIEW-01: the robot posts JPEG frames of an open live view.
  ["POST", /^\/api\/devices\/me\/stream\/[^/]+\/?$/],
  // ROBOT-VISION-01: the robot posts one JPEG camera picture for its short-lived scene description (lib/robotVision.ts).
  ["POST", /^\/api\/devices\/me\/vision\/?$/],
  // HUM-95: one JPEG in, hand landmarks out; no image is retained.
  ["POST", /^\/api\/devices\/me\/hands\/?$/],
  ["POST", /^\/api\/devices\/me\/survey\/[A-Za-z0-9_-]{1,64}\/(frame|finish)\/?$/],
  // ATTENTIVE-01: a robot listening without a wake word asks whether it may answer (lib/attentiveListening.ts).
  ["POST", /^\/api\/devices\/me\/attention\/?$/],
  ["POST", /^\/api\/devices\/me\/notices\/?$/],
  ["POST", /^\/api\/devices\/me\/notices\/resolve\/?$/],
  // ROBOT-TEST-01: the robot returns one part self-test result to the waiting admin request.
  ["POST", /^\/api\/devices\/me\/self-test\/[^/]+\/?$/],
];

export function robotSessionMayReach(method: string, path: string): boolean {
  return ROBOT_SESSION_ROUTES.some(([m, pattern]) => m === method && pattern.test(path));
}

// With Robots off, only the two robot socket upgrades pass, so those routes can close with 4403 robots_off,
// the code the robot reads. Every other robot request, Upgrade header or not, gets the 403.
const ROBOT_SOCKET_PATHS = /^\/api\/(devices\/me\/events|stt\/stream)\/?$/;
function robotSocketUpgrade(c: Context<AppEnv>): boolean {
  return c.req.method === "GET" && ROBOT_SOCKET_PATHS.test(c.req.path) && c.req.header("upgrade")?.toLowerCase() === "websocket";
}

// requireAuth and requireRole used to duplicate this whole sequence
// (found by a code review, 2026-09-04): now both call it once.
function authenticate(c: Context<AppEnv>): PersonRow | Response {
  if (crossSiteRejected(c)) return c.json({ error: "Cross-site request blocked" }, 403);
  const token = getCookie(c, "session");
  if (!token) return c.json({ error: "Unauthorized" }, 401);

  const person = resolveSession(token);
  if (!person) return c.json({ error: "Unauthorized" }, 401);

  const deviceId = resolveSessionDeviceId(token);
  const device = deviceId ? getDeviceById(deviceId) : null;
  // A session naming a device whose row is gone fails closed too: it cannot
  // happen today (the FK and deleteDevice()), but it must never read as an
  // unscoped person session if it ever does.
  if (deviceId && !device) return c.json({ error: "Unauthorized" }, 401);
  if (device?.kind === "robot" && !robotsEnabled() && !robotSocketUpgrade(c)) return c.json({ error: ROBOTS_OFF_MESSAGE }, 403);
  if (device?.kind === "robot" && !robotSessionMayReach(c.req.method, c.req.path)) {
    return c.json({ error: "Forbidden" }, 403);
  }
  c.set("sessionId", hashSessionToken(token));
  // ROBOT-VOICE-01: a paired device's session says which device speaks (routes/tts.ts picks that robot's voice).
  if (deviceId) c.set("deviceId", deviceId);
  return person;
}

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const result = authenticate(c);
  if (result instanceof Response) return result;
  c.set("person", result);
  await next();
});

/** Require the signed-in person to hold one of `roles` exactly (not a rank
 * comparison: 4.2's grants are per-capability, not "admin implies adult"). */
export function requireRole(...roles: Role[]) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const result = authenticate(c);
    if (result instanceof Response) return result;
    if (!roles.includes(result.role as Role)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    c.set("person", result);
    await next();
  });
}

/** Step 7: "grants are added beside roles this wave: every requireRole
 * call gains a grant check that passes when either allows, so nothing a
 * family can do today stops working" (session-f-platform-and-trust.md,
 * step 7). Purely additive - an active ALLOW grant on `action` opens the
 * gate for someone outside `roles`, the same OR every one of these
 * routes already extends to owner over admin-only actions elsewhere.
 * It never narrows what `roles` already allows: a grant's deny is a
 * finer-grained concept that belongs to lib/permissions.ts's
 * effectivePermissions(), not to knocking an owner/admin off their own
 * management routes. `action` is a real grant-actions.json entry only
 * where one exists today (people.manage, people.grant, backups.run,
 * backups.restore, relationships.manage) - call sites with no natural
 * action yet (host.ts, plugins.ts, scheduler.ts, repairs.ts, memory.ts's
 * maintenance/run, totp.ts) stay on requireRole() above, documented in
 * docs/dev/session-f.md as needing a vocabulary entry before they can
 * gain one, not silently mechanically converted for no behavioral gain. */
export function requireRoleOrGrant(roles: Role[], action: string) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const result = authenticate(c);
    if (result instanceof Response) return result;
    if (!roles.includes(result.role as Role) && !personIsGranted(result.id, action)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    c.set("person", result);
    await next();
  });
}

// FACE-03: a session tied to a paired device, not just any signed-in
// person - the gate a route needs before it can hand out something like
// a plaintext biometric embedding to "whoever redeemed this device's
// token," rather than to any browser session the same person happens to
// be signed into elsewhere. Reuses authenticate() for the ordinary
// cookie/CSRF/person checks (never duplicated, same reasoning
// requireRole/requireRoleOrGrant above already follow), then layers the
// device check on top. Shared groundwork for the unstarted
// ROBOT-ROUTES-01 (docs/BACKLOG.md), so both axes that item will need are
// real parameters, not hardcoded to this item's own caller: `kind` (not
// hardcoded to "robot") and `capability` (optional - a code review on
// this item, 2026-09-28, found an earlier version hardcoding the
// `camera` check unconditionally inside this function; ROBOT-ROUTES-01's
// own planned routes in BACKLOG.md, turn/cancel/stt/tts, are not
// camera-related, so a robot device with no camera would have gotten a
// wrongful 403 from every one of them the moment that item reused this
// function for kind "robot"). Passing no capability admits any device of
// the right kind; GET /api/biometric-prints/sync (this item's own
// caller) passes "camera" because a robot with no camera has no
// legitimate reason to hold face-recognition data at all.
//
// 401 vs 403 (BACKLOG.md's own FACE-03 exit criterion is the concrete
// tie-breaker: "a person's session (admin included) gets 403 from the
// sync route... deleting the device's next pull is 401"): 401 is
// reserved for authenticate() itself failing - no cookie, an invalid or
// expired one, or a session whose row is simply gone (exactly what
// deleteDevice() now does to a revoked device's session, so a revoked
// robot's next pull hits this with no session to find at all). A person
// who authenticates FINE but isn't a device - an ordinary signed-in
// household member, admin included - gets 403, the same "you are who you
// say you are, but that's not enough" answer requireRole already gives a
// wrong-role person; so does a real device of the wrong kind, or missing
// a required capability.
export function requireDeviceSession(kind: DeviceKind, capability?: string) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const result = authenticate(c);
    if (result instanceof Response) return result;

    const token = getCookie(c, "session");
    const deviceId = token ? resolveSessionDeviceId(token) : null;
    const device = deviceId ? getDeviceById(deviceId) : null;
    if (!device || device.kind !== kind || (capability !== undefined && !device.capabilities.includes(capability))) {
      return c.json({ error: "Forbidden" }, 403);
    }

    c.set("person", result);
    c.set("deviceId", deviceId!);
    await next();
  });
}

// Session C step 8 (session-c-brain-and-voice.md): a SEPARATE gate from
// requireAuth/requireRole above on purpose - those authenticate a
// browser's own cookie session (CSRF-checked, SameSite=Strict); this
// authenticates an external client (an OpenAI-compatible caller, a
// Wyoming satellite) presenting a bearer API token, a completely
// different credential with no cookie or CSRF concept at all. Deliberately
// does not fall back to a cookie session if no token is present - an
// inbound API surface should never silently also accept "whatever browser
// session happens to be attached to this request," which isn't a
// coherent concept for a satellite or a script calling in anyway.
export interface ApiKeyDoor {
  /** Also read the secret from an `x-api-key` header when no bearer is sent (the Anthropic wire's own header). */
  xApiKey?: boolean;
  /** Render a refusal in this door's own wire format. Without it the turn door's plain body is used. */
  refuse?: (c: Context<AppEnv>, reason: Extract<ApiKeyOutcome, { ok: false }>["reason"]) => Response;
}
export function requireApiKey(scope: ApiKeyScope, door: ApiKeyDoor = {}) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const authHeader = c.req.header("authorization");
    const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice("Bearer ".length) : undefined;
    const token = bearer ?? (door.xApiKey ? c.req.header("x-api-key") : undefined);
    // One refusal for a missing, unknown, wrong, expired, revoked or wrong-scope key, so a key id cannot be probed.
    const refuse = (reason: Extract<ApiKeyOutcome, { ok: false }>["reason"]) =>
      door.refuse ? door.refuse(c, reason) : c.json({ error: "Unauthorized", message: API_KEY_REFUSAL }, 401);
    if (!token) return refuse("invalid");

    const outcome = resolveApiKeyOutcome(token, scope, keyOriginOf(getClientIp(c)));
    if (!outcome.ok) return refuse(outcome.reason);
    c.set("person", outcome.person);
    const rpm = outcome.key.limits?.requests_per_minute;
    c.set("apiKey", { id: outcome.key.id, requestsPerMinute: typeof rpm === "number" && rpm > 0 ? rpm : null, ...(outcome.key.sessionId ? { sessionId: outcome.key.sessionId, keyTier: outcome.key.tier ?? "standard" } : {}) });
    await next();
  });
}

export type OfflineScope = "media.offline" | "offline.records";
/** Bearer admission is opt-in at each route. Never use this in the general session authenticator. `scope` is one scope, or a function
 * naming the scopes that admit this request (any one is enough): the generic offline routes accept a media-only grant for media. */
export function requireDeviceScope(scope: OfflineScope | ((c: Context<AppEnv>) => readonly OfflineScope[])) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const allowed = typeof scope === "function" ? scope(c) : [scope];
    const granted = (list: readonly string[]) => allowed.some((s) => list.includes(s));
    const authorization = c.req.header("authorization");
    if (authorization !== undefined) {
      const match = /^Bearer ([^ ]+)$/i.exec(authorization);
      const identity = match ? resolveDeviceToken(match[1]!) : null;
      const device = identity ? getDeviceById(identity.deviceId) : null;
      // `device_revoked` is the one code the browser treats as "wipe kept copies"; a missing scope is not a revocation.
      if (!identity || !device) return c.json({ error: "This device is no longer paired with Home. Pair it again to keep files.", code: "device_revoked" }, 403);
      if (!granted(device.offlineScope) || !mayHoldMediaOffline(device)) {
        return c.json({ error: "This device cannot keep these files. Sign in to Home and check its offline permission, or pair it again.", code: "offline_scope_missing" }, 403);
      }
      c.set("person", identity.person);
      c.set("deviceId", device.id);
      // At most one write a minute per token: a range-heavy player must not turn into a write per request.
      const stamp = Date.now();
      db.update(deviceTokens).set({ lastSeenAt: new Date(stamp).toISOString() })
        .where(and(eq(deviceTokens.tokenHash, hashDeviceToken(match![1]!)), or(isNull(deviceTokens.lastSeenAt), lt(deviceTokens.lastSeenAt, new Date(stamp - 60_000).toISOString())))).run();
    } else {
      const result = authenticate(c);
      if (result instanceof Response) return result;
      const token = getCookie(c, "session")!;
      const deviceId = resolveSessionDeviceId(token);
      // Redeeming a device bearer for a cookie must not bypass the offline scope.
      const sessionDevice = deviceId ? getDeviceById(deviceId) : null;
      if (deviceId && (!sessionDevice || !granted(sessionDevice.offlineScope) || !mayHoldMediaOffline(sessionDevice))) {
        return c.json({ error: "This device has no offline permission. Sign in on your own browser to change it.", code: "offline_scope_missing" }, 403);
      }
      // A child or teen keeps media only on a device a grown-up granted: a plain browser session has no device to grant.
      if (!deviceId && mediaBandOf(result) !== "adult") {
        return c.json({ error: "A grown-up needs to allow keeping copies on this device. Ask a grown-up to turn it on in Settings, Devices.", code: "guardian_grant_required" }, 403);
      }
      c.set("person", result);
      if (deviceId) c.set("deviceId", deviceId);
    }
    c.header("Cache-Control", "private, no-store");
    await next();
  });
}
