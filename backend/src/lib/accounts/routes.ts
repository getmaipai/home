// ACCT-UI-01a: the linked-account routes over the ACCT-STORE-01 store (./store). The secret goes in on link or replace and
// never comes back out of any route; the verifier is injected so tests (and later the IMAP adapter) decide whether a sign-in
// works, and its result never carries server text. Style follows the git-connections routes in src/routes/settings.ts.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { listAccounts, linkAccount, replaceSecret, revokeAccount, markAccountFailing, AccountStoreError, type LinkedAccountVerb } from "./store";
import { createLinkVerifier } from "./linkVerify";
import { trigger } from "@/lib/notifications";

/** Whether a provider accepts these credentials, checked before anything is stored. The result is yes/no only: no server text
 * rides back, so a provider's own error string can never reach a person unreviewed. */
export interface AccountVerifier {
  verify(input: { provider: string; account: string; secret: string }): Promise<{ ok: true } | { ok: false }>;
}

// The default is the real verifier (./linkVerify): it proves a sign-in by opening and closing one IMAP session.
const defaultVerifier: AccountVerifier = createLinkVerifier();
let verifier: AccountVerifier = defaultVerifier;

/** Installs a verifier for tests, or restores the real default with null. */
export function setAccountVerifierForTests(v: AccountVerifier | null): void {
  verifier = v ?? defaultVerifier;
}

const VerbSchema = z.enum(["mail_read", "mail_send", "calendar_read", "calendar_write"]);
const ProviderSchema = z.enum(["icloud", "fastmail", "imap", "other"]);

// An iCloud app-specific password is exactly four groups of four lowercase letters; anything shaped like a normal password is
// refused before the network is touched, with the copy that says which field is wrong.
const ICLOUD_SECRET = /^[a-z]{4}-[a-z]{4}-[a-z]{4}-[a-z]{4}$/;
const ICLOUD_HINT = "Use an app-specific password from your Apple Account page (four groups of four letters), not your Apple password.";
const VERIFY_FAILED = "The sign-in did not work. Check the address and the app password, then try again.";

/** The per-provider secret check that happens BEFORE the verifier: iCloud wants the app-password shape, imap takes any
 * non-empty secret (zod already enforces non-empty). Null means the shape is acceptable. */
function secretShapeRefusal(provider: string, secret: string): string | null {
  if (provider === "icloud" && !ICLOUD_SECRET.test(secret)) return ICLOUD_HINT;
  return null;
}

const LinkedAccountSchema = z.object({
  id: z.string(), person_id: z.string(), provider: z.string(), account: z.string(), label: z.string().optional(),
  auth: z.enum(["password", "oauth"]), verbs: z.array(VerbSchema), granted_scopes: z.array(z.string()),
  status: z.enum(["active", "failing", "expired", "revoked"]),
  expires_at: z.string().nullable(), last_checked_at: z.string().nullable(), provenance: z.string(), hlc: z.string(),
});

const LinkInputSchema = z.object({
  provider: ProviderSchema, account: z.string().min(1), label: z.string().optional(), secret: z.string().min(1),
  verbs: z.array(VerbSchema).default(["mail_read"]),
});
const ReplaceInputSchema = z.object({ secret: z.string().min(1) });
const idParam = z.object({ id: z.string().min(1) });

export const accountsRoutes = apiRouter();

accountsRoutes.openapi(createRoute({
  method: "get", path: "/", tags: ["Accounts"],
  summary: "List the signed-in person's linked accounts (never a secret)",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ accounts: z.array(LinkedAccountSchema) }) } }, description: "The person's linked accounts." }, ...errorResponses({ 401: "Not signed in" }) },
}), (c) => c.json({ accounts: listAccounts(c.get("person").id) }, 200));

accountsRoutes.openapi(createRoute({
  method: "post", path: "/", tags: ["Accounts"],
  summary: "Link an account. The secret is verified first, stored encrypted and never returned.",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: LinkInputSchema } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ account: LinkedAccountSchema }) } }, description: "The new account." },
    ...errorResponses({ 400: "The secret's shape or the sign-in failed", 401: "Not signed in" }) },
}), async (c) => {
  const body = c.req.valid("json");
  const refusal = secretShapeRefusal(body.provider, body.secret);
  if (refusal) return c.json({ error: refusal }, 400);
  // Verify FIRST: a refused sign-in stores nothing, so a typo costs the person nothing.
  const checked = await verifier.verify({ provider: body.provider, account: body.account, secret: body.secret });
  if (!checked.ok) return c.json({ error: VERIFY_FAILED }, 400);
  try {
    const account = linkAccount(c.get("person").id, {
      provider: body.provider, account: body.account, ...(body.label === undefined ? {} : { label: body.label }),
      auth: "password", verbs: body.verbs as LinkedAccountVerb[], secret: body.secret, provenance: "user",
    });
    return c.json({ account }, 200);
  } catch (e) {
    return c.json({ error: e instanceof AccountStoreError ? e.message : "The account could not be linked. Check the details and try again." }, 400);
  }
});

accountsRoutes.openapi(createRoute({
  method: "post", path: "/{id}/replace", tags: ["Accounts"],
  summary: "Replace a live account's secret. The new secret is verified against the row's provider and account first; on a failed verify the old secret stays.",
  middleware: [requireAuth] as const,
  request: { params: idParam, body: { content: { "application/json": { schema: ReplaceInputSchema } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ account: LinkedAccountSchema }) } }, description: "The account with its new secret." },
    ...errorResponses({ 400: "The sign-in failed; the old secret stays", 401: "Not signed in", 404: "No such account" }) },
}), async (c) => {
  const { id } = c.req.valid("param");
  const { secret } = c.req.valid("json");
  const actorId = c.get("person").id;
  const row = listAccounts(actorId).find((a) => a.id === id);
  if (!row || row.status === "revoked") return c.json({ error: "No such account. Reload the list and try again." }, 404);
  const refusal = secretShapeRefusal(row.provider, secret);
  if (refusal) return c.json({ error: refusal }, 400);
  const checked = await verifier.verify({ provider: row.provider, account: row.account, secret });
  if (!checked.ok) return c.json({ error: VERIFY_FAILED }, 400);
  const replaced = replaceSecret(actorId, id, { secret });
  if (!replaced) return c.json({ error: "No such account. Reload the list and try again." }, 404);
  return c.json({ account: replaced }, 200);
});

accountsRoutes.openapi(createRoute({
  method: "delete", path: "/{id}", tags: ["Accounts"],
  summary: "Disconnect one of the signed-in person's accounts and wipe its secret",
  middleware: [requireAuth] as const,
  request: { params: idParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Disconnected." },
    ...errorResponses({ 401: "Not signed in", 404: "No such account" }) },
}), (c) => revokeAccount(c.get("person").id, c.req.valid("param").id)
  ? c.json({ success: true as const }, 200)
  : c.json({ error: "No such account. Reload the list and try again." }, 404));

/** Called by whatever uses an account when the provider refuses its secret: the row turns failing (once) and the OWNER gets
 * the declared notification - the person, never Repairs. Fire-and-forget like shares.ts: this must never fail or gain
 * latency because a notification attempt did, and the log line stays plain, without the secret. */
export async function reportAccountFailure(personId: string, id: string): Promise<void> {
  if (!markAccountFailing(personId, id)) return;
  const row = listAccounts(personId).find((a) => a.id === id);
  const label = row?.label ?? row?.account ?? "A linked account";
  void trigger("account.failing", { label }, { personId }).catch((err: unknown) =>
    console.error(`[accounts] account.failing notification failed: ${(err as Error).message}`),
  );
}
