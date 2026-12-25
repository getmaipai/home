import { controlsForNewPerson } from "@/lib/audience";
import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, isNull } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { people, personCredentials } from "@/db/schema";
import { hashSecret, secretDigitsOf } from "@/lib/secret";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { requireAuth, requireRoleOrGrant, ROLE_LADDER, invalidateSessionCacheForPerson, type Role } from "@/middleware/auth";
import { toRoster, parsePersonCandidate, personToDbValues, guestExpiryProblem, guestControlsProblem } from "@/lib/personShape";
import { listActivePeople } from "@/lib/access";
import { validateDisplayName, validateSecret } from "@/lib/validation";
import { canManage, checkRoleChange, commitPersonUpdate, deletePerson, deletePeople, memorializePerson, type PersonEdit } from "@/lib/personLifecycle";
import { requiresCredential, roleRequiresCredential } from "@/lib/personAuthMethods";
import { effectivePermissions } from "@/lib/permissions";
import { apiRouter, errorResponses, idParamSchema, respond } from "@/lib/openapi";
import { blocklistIds } from "@/lib/blocklists/policy";
import { backToUserDefaults, changeOverrides, resetBlocklistRow, hiddenOwnChoice, siteBlocksView } from "@/lib/settingsLayers";
import { Person } from "@maipai/spec/gen/ts/person.js";
import { listOverrideValues, listTeenBriefValue, setValue, getSettingValueForPerson, SESSION_LOCK_REQUIRED_KEY, SESSION_LOCK_TIMEOUT_KEY } from "@/lib/settings";
import { isOwnerOrAdmin, canAccessPerson } from "@/lib/access";
import { personAccessView } from "@/lib/accessView";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { exportPersonFiles, personFilesFate } from "@/lib/storage/personFiles";
import { apiError } from "@/lib/apiErrorCopy";
import { personFeatures, activePerson } from "@/lib/personFeatures";
import { ResolvedSettingSchema } from "@/routes/settings";

export const peopleRoutes = apiRouter();

// The household roster shape every route below returns: a Person with
// birthdate left out (4.2: birthdate is core-only). Derived from the
// real generated spec schema with `.omit()` rather than redescribed by
// hand, the same "one definition" reasoning lib/personShape.ts's own
// toRoster() already applies at the lib layer.
const RosterSchema = Person.omit({ birthdate: true }).extend({ age_band: z.enum(["child", "teen", "adult"]) });

// INCOGNITO-07: session lock's two settings-backed fields, merged onto
// the roster shape the same way auth.ts's own RosterSchema adds
// hasSecret/hasPasskeys - derived values, not part of the Person spec
// itself, so this extends the LOCAL schema rather than touching
// commons's person.schema.json. Visible to everyone on the roster the
// same as role already is (both are account-level facts, not private
// content like memories or conversations), which is what lets an
// admin's Users list show and edit another person's value with no
// separate, admin-only read route.
const RosterWithSecuritySchema = RosterSchema.extend({
  sessionLockRequired: z.boolean(),
  sessionLockTimeoutMinutes: z.number(),
});

function withSessionLock<T extends { id: string }>(roster: T): T & { sessionLockRequired: boolean; sessionLockTimeoutMinutes: number } {
  return {
    ...roster,
    sessionLockRequired: getSettingValueForPerson(roster.id, SESSION_LOCK_REQUIRED_KEY) as boolean,
    sessionLockTimeoutMinutes: getSettingValueForPerson(roster.id, SESSION_LOCK_TIMEOUT_KEY) as number,
  };
}

// Every signed-in person can see the household roster (who's who, not
// management). Full admin views (birthdate, credential status per person)
// are a follow-up once the People page exists (6, 12).
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["People"],
  summary: "The household roster",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(RosterWithSecuritySchema) } }, description: "Every active person." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
peopleRoutes.openapi(listRoute, (c) => c.json(listActivePeople().map(toRoster).map(withSessionLock), 200));

// Who may create which role. Not spelled out verbatim in platform plan 4.2
// (capability grants for "manage people" land with a later release); this
// is a documented judgment call (see home/docs/dev.md) narrower than
// "any admin can mint any role": only the owner can create another owner
// or an admin, so an admin account can never unilaterally create a peer.
const CREATABLE_BY: Record<Role, Role[]> = {
  owner: [...ROLE_LADDER],
  admin: ["adult", "teen", "child", "guest"],
  adult: [],
  teen: [],
  child: [],
  guest: [],
};

const createRoute_ = createRoute({
  method: "post",
  path: "/",
  tags: ["People"],
  summary: "Create a new household profile",
  middleware: [requireRoleOrGrant(["owner", "admin"], "people.manage")] as const,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            displayName: z.string().optional(),
            nickname: z.string().nullable().optional(),
            birthdate: z.unknown().optional().openapi({ deprecated: true, description: "Ignored. Choose the person's role instead." }),
            role: z.string().optional(),
            avatarSeed: z.string().optional(),
            secret: z.string().optional(),
            localOnly: z.boolean().optional(),
            guestExpiresAt: z.string().nullable().optional(),
            controls: z.enum(["child", "teen", "adult"]).nullable().optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: { content: { "application/json": { schema: RosterSchema } }, description: "Created." },
    ...errorResponses({ 400: "Invalid displayName/role/secret/controls", 401: "Not signed in", 403: "Not allowed to create this role" }),
  },
});
peopleRoutes.openapi(createRoute_, async (c) => {
  const actor = c.get("person");
  const body = c.req.valid("json");

  const displayName = validateDisplayName(body.displayName);
  if (!displayName.ok) return c.json(apiError(displayName.code), 400);

  const role = body.role as Role;
  if (!ROLE_LADDER.includes(role)) {
    return c.json({ error: `role must be one of ${ROLE_LADDER.join(", ")}` }, 400);
  }
  const allowed = CREATABLE_BY[actor.role as Role] ?? [];
  if (!allowed.includes(role)) {
    return c.json({ error: `${actor.role} cannot create a ${role} profile` }, 403);
  }

  // 4.1: "Admins must authenticate with a PIN" generalizes here to owner
  // and admin both, since either can manage the household. A PIN-free
  // owner or admin profile is a one-request takeover for anyone who can
  // reach the API.
  //
  // adult joined this list (issues #35/#47, 2026-09-06): CONTENT_CEILINGS'
  // adult band already answers with profanity/sexual/violence
  // unrestricted, and role: "adult" alone (no ceiling/grant check
  // involved) already gates real authorization - routes/approvals.ts's
  // requireRole("owner","admin","adult") and lib/commands.ts's
  // MIN_ROLE_TO_CREATE. A secret-free adult profile was reachable by any
  // device on the LAN with a bare tap of /api/auth/select and got all of
  // that - exactly the "never the default for a new profile" case
  // CLAUDE.md's Safety invariants section rules out. This is deliberately
  // NOT fixed by touching contentCeiling.ts's hasUnrestrictedGrant() or
  // any ceiling lookup: that gate gulf is for a further, still-unwired
  // "unrestricted mode" tier PAST the adult ceiling (grant.schema.json's
  // own header notes reconciling an age-blind grant system with an
  // age-shaped safety invariant is still an open, unresolved question,
  // docs/BACKLOG.md's "Resolve the unrestricted-mode age collision") -
  // collapsing the two would silently resolve that open question here,
  // and would do nothing for the approvals/commands exposure anyway.
  if (roleRequiresCredential(role) && !body.secret) {
    return c.json({ error: `a ${role} profile requires a secret` }, 400);
  }
  let secret: string | undefined;
  if (body.secret !== undefined) {
    const validated = validateSecret(body.secret);
    if (!validated.ok) return c.json(apiError(validated.code), 400);
    secret = validated.value;
  }

  const guestExpiresAt = body.guestExpiresAt ?? null;
  const guestProblem = guestExpiryProblem(role, guestExpiresAt);
  if (guestProblem) return c.json({ error: guestProblem }, 400);
  const controls = controlsForNewPerson(role, body.controls);
  const controlsProblem = guestControlsProblem(role, controls);
  if (controlsProblem) return c.json({ error: controlsProblem }, 400);

  const now = new Date().toISOString();
  const id = newPersonId();

  // Validate the spec shape before writing. Legacy birthdate input is inert.
  const candidate = parsePersonCandidate({
    id,
    display_name: displayName.value,
    nickname: body.nickname ?? null,
    birthdate: null,
    role,
    avatar_seed: body.avatarSeed ?? id,
    source: "hub",
    local_only: body.localOnly ?? false,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    hlc: nextHlc(),
    enabled: true,
    guest_expires_at: guestExpiresAt,
    controls,
    memorialized_at: null,
  });
  if (!candidate.success) {
    return c.json({ error: candidate.error.issues.map((i) => i.message).join("; ") }, 400);
  }

  const secretHash = secret ? await hashSecret(secret) : null;
  sqlite.transaction(() => {
    db.insert(people).values(personToDbValues(candidate.data)).run();
    if (secretHash) db.insert(personCredentials).values({ personId: id, secretHash, secretDigits: secretDigitsOf(secret!), failedAttempts: 0, createdAt: now, updatedAt: now }).run();
  })();

  return c.json(toRoster(db.select().from(people).where(eq(people.id, id)).get()!), 201);
});

// Editing and deleting a person (2026-09-05). Both were named in
// docs/BACKLOG.md as "no backend route exists for either, not just
// missing UI"; lib/personLifecycle.ts holds the rules and the erasure,
// with the reasoning for each.
const patchRoute = createRoute({
  method: "patch",
  path: "/{id}",
  tags: ["People"],
  summary: "Edit a person's profile",
  middleware: [requireAuth] as const,
  request: {
    params: idParamSchema("id"),
    body: {
      content: {
        "application/json": {
          schema: z.object({
            displayName: z.string().optional(),
            nickname: z.string().nullable().optional(),
            // PEOPLE-PROFILE-01: the profile page's own Edit dialog. The
            // final parsePersonCandidate() call below is what actually
            // enforces bio's 160-char cap and accent's named enum (the
            // same spec Person shape every other field here is validated
            // against) - no separate check needed, same as nickname above.
            bio: z.string().nullable().optional(),
            accent: z.string().nullable().optional(),
            birthdate: z.unknown().optional().openapi({ deprecated: true, description: "Ignored. Choose the person's role instead." }),
            role: z.string().optional(),
            avatarSeed: z.string().optional(),
            localOnly: z.boolean().optional(),
            enabled: z.boolean().optional(),
            guestExpiresAt: z.string().nullable().optional(),
            controls: z.enum(["child", "teen", "adult"]).nullable().optional(),
            // INCOGNITO-07: routed through settings.ts's setValue(), not a
            // person-table column - assertCanSetSessionLock() there is the
            // actual authorization (owner/admin only, any target), checked
            // before any other field on this request is written.
            sessionLockRequired: z.boolean().optional(),
            sessionLockTimeoutMinutes: z.number().int().min(1).max(120).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: { content: { "application/json": { schema: RosterWithSecuritySchema } }, description: "Updated." },
    ...errorResponses({ 400: "Invalid role/displayName/bio/accent/guestExpiresAt/controls", 401: "Not signed in", 403: "Not allowed to edit this person", 404: "No such person" }),
  },
});
peopleRoutes.openapi(patchRoute, async (c) => {
  const actor = c.get("person");
  const id = c.req.valid("param").id;
  const target = db
    .select()
    .from(people)
    .where(and(eq(people.id, id), isNull(people.deletedAt)))
    .get();
  if (!target) return c.json({ error: "no such person" }, 404);

  if (!canManage(actor, target)) {
    return c.json({ error: `${actor.role} cannot edit a ${target.role} profile` }, 403);
  }

  const rawBody = c.req.valid("json");
  const body = rawBody as PersonEdit;

  if (actor.role === "guest" && actor.id === target.id && rawBody.controls !== undefined) {
    return c.json({ error: "You cannot change your own controls. Ask an owner or admin." }, 403);
  }

  // INCOGNITO-07: checked before anything on this request is written
  // (same "whole request refused together" reasoning as the role check
  // below) - settings.ts's setValue() is the actual enforcement, called
  // once the rest of this edit has committed, but its own gate is a pure
  // actor check with no value-dependent branch (the boolean/1-120-range
  // shape is already guaranteed by this route's own Zod body schema), so
  // pre-checking it here costs nothing and keeps a refused session-lock
  // change from applying alongside an otherwise-successful rename/role
  // change.
  if ((rawBody.sessionLockRequired !== undefined || rawBody.sessionLockTimeoutMinutes !== undefined) && !isOwnerOrAdmin(actor)) {
    return c.json({ error: "only owner or admin may change session lock settings" }, 403);
  }

  // localOnly remains owner/admin-only, including self-edits. Legacy
  // birthdate input is ignored for every actor.
  if (actor.id === id && !isOwnerOrAdmin(actor)) {
    if (body.localOnly !== undefined) {
      return c.json({ error: "localOnly can only be changed by an owner or admin" }, 403);
    }
  }

  // The role is checked before anything is written, so a request that
  // changes a name AND an illegal role changes neither.
  let nextRole = target.role;
  if (body.role !== undefined && body.role !== target.role) {
    const check = checkRoleChange(actor, target, body.role, requiresCredential(id));
    if (!check.ok) return respond(c, check);
    nextRole = check.value;
  }

  let displayName = target.displayName;
  if (body.displayName !== undefined) {
    const validated = validateDisplayName(body.displayName);
    if (!validated.ok) return c.json(apiError(validated.code), 400);
    displayName = validated.value;
  }

  // Disabling yourself has the same "locks the household out" shape
  // deleting or demoting your own profile already refuses - blocked for
  // the same reason.
  if (body.enabled === false && actor.id === id) {
    return c.json(apiError("cannot_disable_self"), 403);
  }

  const guestExpiresAt = body.guestExpiresAt !== undefined ? body.guestExpiresAt : target.guestExpiresAt;
  if (actor.id === target.id && actor.role === "guest" && body.guestExpiresAt !== undefined) {
    return c.json(apiError("guest_stay_ask_adult"), 403);
  }
  const guestProblem = guestExpiryProblem(nextRole, guestExpiresAt);
  if (guestProblem) return c.json({ error: guestProblem }, 400);
  const controls = (body.controls !== undefined ? body.controls : (nextRole === "guest" ? target.controls ?? null : null)) as "child" | "teen" | "adult" | null;
  const controlsProblem = guestControlsProblem(nextRole, controls);
  if (controlsProblem) return c.json({ error: controlsProblem }, 400);

  const now = new Date().toISOString();
  // Validate the whole Person, preserving the stored compatibility field.
  const candidate = parsePersonCandidate({
    id: target.id,
    display_name: displayName,
    nickname: body.nickname !== undefined ? body.nickname : target.nickname,
    bio: body.bio !== undefined ? body.bio : target.bio,
    accent: body.accent !== undefined ? body.accent : target.accent,
    birthdate: target.birthdate,
    role: nextRole,
    avatar_seed: body.avatarSeed ?? target.avatarSeed,
    source: target.source,
    local_only: body.localOnly ?? target.localOnly,
    created_at: target.createdAt,
    updated_at: now,
    deleted_at: null,
    hlc: nextHlc(),
    // enabled/guestExpiresAt carried forward explicitly - both have Zod
    // defaults (true / null), so leaving them out of this object would
    // silently RESET them on every edit that doesn't touch them, not
    // preserve the existing value. memorialized_at is never settable
    // here at all: only lib/personLifecycle.ts's memorializePerson()
    // (POST /api/people/:id/memorialize) may set it.
    enabled: body.enabled ?? target.enabled,
    guest_expires_at: guestExpiresAt,
    controls,
    memorialized_at: target.memorializedAt,
  });
  if (!candidate.success) {
    return c.json({ error: candidate.error.issues.map((i) => i.message).join("; ") }, 400);
  }

  // Validate every settings-backed field before committing the profile so a
  // settings refusal cannot leave the PATCH half applied.
  if (rawBody.sessionLockRequired !== undefined) {
    if (typeof rawBody.sessionLockRequired !== "boolean") return c.json({ error: "sessionLockRequired must be true or false" }, 400);
    if (!isOwnerOrAdmin(actor)) return c.json({ error: "only owner or admin may change session lock settings" }, 403);
    const targetRole = db.select({ role: people.role }).from(people).where(eq(people.id, id)).get()?.role;
    if (actor.role !== "owner" && actor.id !== id && (targetRole === "owner" || targetRole === "admin")) return c.json({ error: "only owner or admin may change session lock settings" }, 403);
  }
  if (rawBody.sessionLockTimeoutMinutes !== undefined) {
    if (!Number.isInteger(rawBody.sessionLockTimeoutMinutes) || (rawBody.sessionLockTimeoutMinutes as number) < 1 || (rawBody.sessionLockTimeoutMinutes as number) > 120) return c.json({ error: "sessionLockTimeoutMinutes must be between 1 and 120" }, 400);
    if (!isOwnerOrAdmin(actor)) return c.json({ error: "only owner or admin may change session lock settings" }, 403);
    const targetRole = db.select({ role: people.role }).from(people).where(eq(people.id, id)).get()?.role;
    if (actor.role !== "owner" && actor.id !== id && (targetRole === "owner" || targetRole === "admin")) return c.json({ error: "only owner or admin may change session lock settings" }, 403);
  }

  // commitPersonUpdate (lib/personLifecycle.ts), not a plain db.update():
  // a review found checkRoleChange()'s own last-owner check above has the
  // identical race COR-5 fixed for deletePerson() - this re-checks it
  // atomically with the write, so a race that loses here returns the
  // same error the early check above would have, instead of silently
  // leaving the household with zero owners.
  const committed = commitPersonUpdate(id, personToDbValues(candidate.data), target.role === "owner" && nextRole !== "owner");
  if (!committed.ok) return respond(c, committed);
  // A cached session carries the whole PersonRow, role included, so a
  // demotion would not take effect until the cache expired: the other
  // case auth.ts's invalidateSessionCacheForPerson was written for.
  // Step 7 (F): a flip to enabled: false needs the exact same treatment -
  // resolveSession()'s query excludes disabled people, but the 10s cache
  // in front of it doesn't re-run that query, so without this an
  // already-cached session would keep authenticating a disabled person
  // for up to 10 more seconds after the admin who disabled them believes
  // it already took effect.
  const candidateEnabled = candidate.data.enabled;
  if (nextRole !== target.role || candidateEnabled !== target.enabled || candidate.data.accent !== target.accent) {
    // accent: SETTINGS-APPEARANCE-01. The shell reads it back through
    // /api/auth/me, which is served from this same cached row.
    invalidateSessionCacheForPerson(id);
  }

  // The pre-check above already proved this actor may set these, for
  // this target, and settings.ts's own assertCanSetSessionLock() is kept
  // in sync with it - but a code review (low effort, before commit)
  // found the first version of this discarded setValue()'s own
  // SettingsOpResult, so a refusal there (the two checks drifting again,
  // some future edit to one and not the other) would have silently
  // returned 200 with the person's field left unchanged, never the 403
  // the code implied was already handled. Checked properly now, the
  // same "return the error, don't swallow it" shape commitPersonUpdate's
  // own result gets above.
  if (rawBody.sessionLockRequired !== undefined) {
    const result = setValue(actor, `person:${id}`, SESSION_LOCK_REQUIRED_KEY, rawBody.sessionLockRequired);
    if (!result.ok) return respond(c, result);
  }
  if (rawBody.sessionLockTimeoutMinutes !== undefined) {
    const result = setValue(actor, `person:${id}`, SESSION_LOCK_TIMEOUT_KEY, rawBody.sessionLockTimeoutMinutes);
    if (!result.ok) return respond(c, result);
  }

  const roster = toRoster(db.select().from(people).where(eq(people.id, id)).get()!);
  return c.json(withSessionLock(roster), 200);
});

// Batch delete (docs/UI.md > Batch actions). Registered before the
// "/:id" DELETE below is irrelevant to Hono's matching here (different
// method and a literal path), but it is kept next to it deliberately:
// the two share every rule, and a change to one that is not made to the
// other is the bug this pairing exists to make obvious.
const batchDeleteRoute = createRoute({
  method: "post",
  path: "/batch-delete",
  tags: ["People"],
  summary: "Delete several people at once",
  middleware: [requireRoleOrGrant(["owner", "admin"], "people.manage")] as const,
  request: {
    body: { content: { "application/json": { schema: z.object({ ids: z.array(z.string()) }) } } },
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            outcomes: z.array(z.object({ id: z.string(), deleted: z.boolean(), reason: z.string().optional() })),
          }),
        },
      },
      description: "One outcome per requested id, in the same words the single-delete route would have used for a failure.",
    },
    ...errorResponses({ 400: "ids is missing, empty, or not a list of strings", 401: "Not signed in", 403: "Not owner/admin" }),
  },
});
peopleRoutes.openapi(batchDeleteRoute, (c) => {
  const actor = c.get("person");
  const { ids } = c.req.valid("json");
  if (ids.length === 0) return c.json({ error: "no one was selected" }, 400);
  return c.json({ outcomes: deletePeople(actor, ids) }, 200);
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/{id}",
  tags: ["People"],
  summary: "Delete a person and erase what the household holds about them",
  middleware: [requireRoleOrGrant(["owner", "admin"], "people.manage")] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            erased: z.object({
              memories: z.number(),
              conversations: z.number(),
              episodes: z.number(),
              feedback: z.number(),
              conversationThreads: z.number(),
              settings: z.number(),
              clonedVoices: z.number(),
              scheduledJobs: z.number(),
              sessions: z.number(),
              entities: z.number(),
              relationships: z.number(),
              grants: z.number(),
              approvals: z.number(),
              attachments: z.number().openapi({ description: "Files nobody else could see, deleted with the person." }),
              filesKeptForHousehold: z.number().openapi({ description: "Files the person had shared, kept for the household." }),
              biometricPrints: z.number(),
            }),
          }),
        },
      },
      description: "What was actually removed, so the household can see the size of the erasure.",
    },
    ...errorResponses({ 400: "Cannot delete this person", 401: "Not signed in", 403: "You cannot delete your own profile, or you cannot manage this role", 404: "No such person" }),
  },
});
peopleRoutes.openapi(deleteRoute, (c) => {
  const actor = c.get("person");
  const result = deletePerson(actor, c.req.valid("param").id);
  if (!result.ok) {
    if (result.status === 400) return c.json({ error: result.error }, 400);
    if (result.status === 403) return c.json({ error: result.error }, 403);
    return c.json({ error: result.error }, 404);
  }
  // The counts come back so the UI can say what was actually removed
  // rather than "done": this is the one action in the product that
  // destroys a person's history, and a family deserves to see the size
  // of it.
  return c.json({ erased: result.value }, 200);
});

// STORE-DELETE-01, decision 5 of household-storage-2026-09-23.md: "an
// export is offered before a removed person's files are purged". The
// confirmation reads this first: how many files go with the person, how
// many stay for the household because they are shared, and whether the
// person asking may download them. Downloading follows the same rule as
// every other person-data export (memory.ts's assertCanForgetOrExport):
// yourself, or a parent for a child. An adult's private files are never
// handed to the admin removing them; the confirmation says so instead.
const FileFateSchema = z.object({ files: z.number(), bytes: z.number() });
const deletionPreviewRoute = createRoute({
  method: "get",
  path: "/{id}/deletion-preview",
  tags: ["People"],
  summary: "What deleting this person would do to their files, and whether you may export them first",
  middleware: [requireRoleOrGrant(["owner", "admin"], "people.manage")] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            files: z.object({ purged: FileFateSchema, keptForHousehold: FileFateSchema }),
            export: z.object({ allowed: z.boolean(), url: z.string().nullable() }),
          }),
        },
      },
      description: "The files that would be deleted, the shared files the household would keep, and the export link when you may use it.",
    },
    ...errorResponses({ 401: "Not signed in", 403: "You cannot manage this person", 404: "No such person" }),
  },
});
peopleRoutes.openapi(deletionPreviewRoute, (c) => {
  const actor = c.get("person");
  const id = c.req.valid("param").id;
  const target = db.select().from(people).where(and(eq(people.id, id), isNull(people.deletedAt))).get();
  if (!target) return c.json({ error: "no such person" }, 404);
  if (!canManage(actor, target)) return c.json({ error: `${actor.role} cannot manage a ${target.role} profile` }, 403);
  const allowed = canAccessPerson(actor, id);
  return c.json({ files: personFilesFate(id), export: { allowed, url: allowed ? `/api/people/${id}/files/export` : null } }, 200);
});

const filesExportRoute = createRoute({
  method: "get",
  path: "/{id}/files/export",
  tags: ["People"],
  summary: "Download every file a person owns, as a gzip tar with their records",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: { content: { "application/gzip": { schema: z.string() } }, description: "files/ holds the bytes, files.json the File records." },
    ...errorResponses({ 401: "Not signed in", 404: "No such person, or not yours to export" }),
  },
});
peopleRoutes.openapi(filesExportRoute, (c) => {
  const actor = c.get("person");
  const id = c.req.valid("param").id;
  const target = db.select({ id: people.id }).from(people).where(and(eq(people.id, id), isNull(people.deletedAt))).get();
  // One answer for "no such person" and "not yours": a 403 would confirm
  // the id exists, the same posture getAttachment() takes.
  if (!target || !canAccessPerson(actor, id)) return c.json({ error: "no such person" }, 404);
  return new Response(exportPersonFiles(id), {
    headers: {
      "content-type": "application/gzip",
      "content-disposition": `attachment; filename="maipai-files-${id}.tar.gz"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
});

// Step 7: BACKLOG.md's "memorialise (read-only profile, PIN cleared,
// sessions revoked, export offered)". A dedicated action, not a PATCH
// field: this has real, irreversible side effects (every credential and
// session is revoked), which a generic field-by-field edit endpoint
// should never trigger as a side effect of setting one flag. "Export
// offered" is a client-side prompt after this succeeds, not something
// this route does itself.
const memorializeRoute = createRoute({
  method: "post",
  path: "/{id}/memorialize",
  tags: ["People"],
  summary: "Memorialise a profile: read-only, every credential and session revoked",
  middleware: [requireRoleOrGrant(["owner", "admin"], "people.manage")] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ id: z.string() }) } }, description: "Memorialised." },
    ...errorResponses({ 403: "You cannot memorialize your own profile, or you cannot manage this role", 404: "No such person" }),
  },
});
peopleRoutes.openapi(memorializeRoute, (c) => {
  const actor = c.get("person");
  const result = memorializePerson(actor, c.req.valid("param").id);
  if (!result.ok) return respond(c, result);
  return c.json(result.value, 200);
});

// Step 7: the effective grant set (denies win) - lib/permissions.ts's own
// header has the full reasoning, including why "safety_stop undeniable"
// needs no special case here. Self, or owner/admin/anyone who can manage
// this person (canManage already covers "self" too) - the same reach
// PATCH already has, since a grant is exactly the kind of thing about a
// person that editing their profile already requires being able to see.
const permissionsRoute = createRoute({
  method: "get",
  path: "/{id}/permissions",
  tags: ["People"],
  summary: "This person's effective, resolved grant set",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: {
      content: { "application/json": { schema: z.array(z.object({ action: z.string(), effect: z.enum(["allow", "deny"]) })) } },
      description: "One entry per action this person has at least one active grant on.",
    },
    ...errorResponses({ 401: "Not signed in", 403: "Not allowed to see this person's permissions", 404: "No such person" }),
  },
});
peopleRoutes.openapi(permissionsRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const target = db.select().from(people).where(and(eq(people.id, id), isNull(people.deletedAt))).get();
  if (!target) return c.json({ error: "no such person" }, 404);
  if (!canManage(actor, target)) {
    return c.json({ error: `${actor.role} cannot see a ${target.role} profile's permissions` }, 403);
  }
  return c.json(effectivePermissions(id), 200);
});

// ACCESS-UI-01 (C7, C10): the admin's feature list for one person. Owner or admin only: the people.grant grant does not open it, and a
// person never reads their own row through it. Booleans and the grant id, nothing else.
const featuresRoute = createRoute({
  method: "get",
  path: "/{id}/features",
  tags: ["People"],
  summary: "Each feature, what this person's role gives, what they can use now, and the grant that changes it",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ features: z.array(z.object({
        id: z.string(), title: z.string(), min_role: z.string(), role_allows: z.boolean(), effective: z.boolean(),
        grant: z.object({ id: z.string(), effect: z.enum(["allow", "deny"]) }).nullable(),
        allow_for_minors: z.literal(true).optional().describe("Only the Coding row: an admin may allow it for a child or teen."),
      })) }) } },
      description: "Every installed feature a person could use, plus Coding (not for a guest).",
    },
    ...errorResponses({ 401: "Not signed in", 403: "Only an owner or admin may see this", 404: "No such person" }),
  },
});
peopleRoutes.openapi(featuresRoute, (c) => {
  const actor = c.get("person");
  if (!isOwnerOrAdmin(actor)) return c.json({ error: "Only an owner or admin can see this. Ask one of them." }, 403);
  const target = activePerson(c.req.valid("param").id);
  if (!target) return c.json({ error: "That person is not in this household. Refresh the people list." }, 404);
  return c.json({ features: personFeatures(target) }, 200);
});

// UNSEEN-01 (C10, rule 6a): an owner or admin sees one person's role, the level each kind of content is held to and which kinds an override
// set. Only the derived shape (lib/accessView.ts); anyone else gets the answer a missing page gets.
const accessRoute = createRoute({
  method: "get",
  path: "/{id}/access",
  tags: ["People"],
  summary: "A person's role, content levels and the overrides that set them (owner and admin)",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({
        role: z.string(),
        ceiling: z.record(z.string(), z.string()),
        overrides: z.array(z.object({ key: z.string(), scope: z.enum(["person", "household"]) })),
        unrated: z.array(z.string()),
      }) } },
      description: "The role, the level for each kind of content, the overrides that set a level and the kinds that show unrated items.",
    },
    ...errorResponses({ 401: "Not signed in", 404: "Not available" }),
  },
});
peopleRoutes.openapi(accessRoute, (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return c.json({ error: NOT_AVAILABLE_HERE }, 404);
  const view = personAccessView(c.req.valid("param").id);
  return view ? c.json(view, 200) : c.json({ error: NOT_AVAILABLE_HERE }, 404);
});

// SETTINGS-LAYERS-01d: a person's site-block categories as layers (global defaults column, user overrides
// column). The viewer only ever reads what settingsLayers lets them read; a teen's own choices never reach
// an admin's screen. Every write goes through the one write gate in lib/settingsLayers.ts.
const SiteBlocksSchema = z.object({
  band: z.enum(["child", "teen", "adult"]),
  label: z.string(),
  resetLabel: z.string(),
  rows: z.array(z.object({ id: z.string(), label: z.string(), does: z.string() })),
  defaults: z.array(z.string()),
  mine: z.array(z.string()),
  locked: z.array(z.string()),
  setBy: z.record(z.string(), z.string()),
});

const siteBlocksGetRoute = createRoute({
  method: "get",
  path: "/{id}/site-blocks",
  tags: ["People"],
  summary: "A person's blocked-site categories: the defaults and their overrides",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: { content: { "application/json": { schema: SiteBlocksSchema } }, description: "The two columns, the label and who set each override." },
    ...errorResponses({ 401: "Not signed in", 403: "Not allowed to see this person's site blocks" }),
  },
});
peopleRoutes.openapi(siteBlocksGetRoute, (c) => {
  const { id } = c.req.valid("param");
  const out = siteBlocksView(c.get("person"), id);
  return out.ok ? c.json(out.value, 200) : c.json({ error: out.error }, 403);
});

const siteBlocksPutRoute = createRoute({
  method: "put",
  path: "/{id}/site-blocks",
  tags: ["People"],
  summary: "Tick or untick one blocked-site category in a person's overrides",
  middleware: [requireAuth] as const,
  request: {
    params: idParamSchema("id"),
    body: { content: { "application/json": { schema: z.object({ id: z.string(), checked: z.boolean() }) } }, required: true },
  },
  responses: {
    200: { content: { "application/json": { schema: SiteBlocksSchema } }, description: "The person's view after the change." },
    ...errorResponses({ 400: "Not a known category", 401: "Not signed in", 403: "Not allowed to change this" }),
  },
});
peopleRoutes.openapi(siteBlocksPutRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const { id: item, checked } = c.req.valid("json");
  if (!blocklistIds().includes(item)) return c.json({ error: "That is not a blocked-site category. Pick one from the list on this page." }, 400);
  if (!hiddenOwnChoice(actor, id, item)) {
    const res = changeOverrides(actor, id, "search.blocklists", checked ? { add: [item] } : { remove: [item] });
    if (!res.ok) return c.json({ error: res.error }, res.status === 400 ? 400 : 403);
  }
  const view = siteBlocksView(actor, id);
  return view.ok ? c.json(view.value, 200) : c.json({ error: view.error }, 403);
});

// CONTENT-POLICY-05 (record 6b): the override keys of one person for an owner or admin: the content level, the unrated choices and the
// filters the admin may see. `canAccessPerson` stays child-only, so this is the one narrow read; the writes use PUT and POST /api/settings,
// whose gates are `assertCanSetAccessKey` and the union write gate. `GET /api/people/:id/access` (UNSEEN-01) is a different read: if it
// lands first, this reads move there.
const overridesGetRoute = createRoute({
  method: "get",
  path: "/{id}/overrides",
  tags: ["People"],
  summary: "A person's content level, unrated choices and filters, for an owner or admin",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: { content: { "application/json": { schema: z.array(ResolvedSettingSchema) } }, description: "Only the override keys the viewer may set for this person." },
    ...errorResponses({ 401: "Not signed in", 403: "Only an owner or admin can see these" }),
  },
});
peopleRoutes.openapi(overridesGetRoute, (c) => {
  const { id } = c.req.valid("param");
  const out = listOverrideValues(c.get("person"), id);
  return out.ok ? c.json(out.value, 200) : c.json({ error: out.error }, 403);
});

// HOME-04: the teen brief switch of one teen for an owner or admin. An admin never reads a teen's other settings, so this is its own narrow read;
// the write is PUT /api/settings (key brief.teen.enabled), whose gate is the key's guardian control.
const teenBriefGetRoute = createRoute({
  method: "get",
  path: "/{id}/teen-brief",
  tags: ["People"],
  summary: "Whether a teen's read-only morning brief is on, for an owner or admin",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id") },
  responses: {
    200: { content: { "application/json": { schema: z.array(ResolvedSettingSchema) } }, description: "One row for a teen, none for anyone else." },
    ...errorResponses({ 401: "Not signed in", 403: "Only an owner or admin can see this" }),
  },
});
peopleRoutes.openapi(teenBriefGetRoute, (c) => {
  const { id } = c.req.valid("param");
  const out = listTeenBriefValue(c.get("person"), id);
  return out.ok ? c.json(out.value, 200) : c.json({ error: out.error }, 403);
});

const siteBlocksResetRoute = createRoute({
  method: "post",
  path: "/{id}/site-blocks/reset",
  tags: ["People"],
  summary: "Put one category, or all of them, back to the age group's setting",
  middleware: [requireAuth] as const,
  request: {
    params: idParamSchema("id"),
    body: { content: { "application/json": { schema: z.object({ id: z.string().optional() }) } }, required: true },
  },
  responses: {
    200: { content: { "application/json": { schema: SiteBlocksSchema } }, description: "The person's view after the reset." },
    ...errorResponses({ 400: "Not a known category", 401: "Not signed in", 403: "Not allowed to change this" }),
  },
});
peopleRoutes.openapi(siteBlocksResetRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const { id: item } = c.req.valid("json");
  // Resetting site blocks names the site-block keys only (CONTENT-POLICY-05: `backToUserDefaults` with no key leaves `content.filters` alone).
  const res = item ? resetBlocklistRow(actor, id, item) : backToUserDefaults(actor, id, []);
  if (!res.ok) return c.json({ error: res.error }, res.status === 400 ? 400 : 403);
  const view = siteBlocksView(actor, id);
  return view.ok ? c.json(view.value, 200) : c.json({ error: view.error }, 403);
});
