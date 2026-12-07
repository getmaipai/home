import { describe, expect, test } from "bun:test";

import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";

import {
  CONTACTS_FIND_MAX,
  ContactsError,
  ContactsFailureKind,
  matchesName,
  type ContactsSession,
} from "./contactsSession";
import {
  CarddavClientOptions,
  CarddavPreset,
  DavContactsClientLike,
  FASTMAIL_CARDDAV_PRESET,
  GOOGLE_CARDDAV_PRESET,
  ICLOUD_CARDDAV_PRESET,
  carddavPresetFor,
  openCarddavSession,
  parseVCard,
} from "./contactsDav";
import { GRAPH_CONTACTS_SCOPES, graphContactsScopes, openGraphContactsSession, type GraphContactsSessionDeps } from "./graphContacts";
import type { TokenSource } from "./mailSession";
import { linkAccount, type LinkedAccountWire } from "./store";
import { googleScopes, microsoftScopes } from "./oauthRoutes";
import { openContactsSessionFor, type SessionDeps } from "./sessions";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };
const PRESET = { serverUrl: "https://carddav.example.com" };
const BOOK = { url: "https://carddav.example.com/books/contacts/" };

/** One vCard as the book stores it; fields are given as raw property lines. */
function vcard(fields: string[]): string {
  return ["BEGIN:VCARD", "VERSION:3.0", "UID:1", ...fields, "END:VCARD"].join("\r\n");
}

interface FakeDavOptions {
  books?: { url: string }[];
  cardsByBook?: Record<string, string[]>;
  loginError?: unknown;
  dataAsBytes?: boolean;
}

/** In-memory stand-in for a tsdav client; also records the options it was built with. */
function fakeDavClient(opts: FakeDavOptions, captured: CarddavClientOptions[]) {
  const books = opts.books ?? [BOOK];
  const client: DavContactsClientLike = {
    async login() {
      if (opts.loginError) throw opts.loginError;
    },
    async fetchAddressBooks() {
      return books;
    },
    async fetchVCards(p: { addressBook: { url: string } }) {
      const cards = opts.cardsByBook?.[p.addressBook.url] ?? [];
      return cards.map((text, i) => ({
        url: `${p.addressBook.url}c${i + 1}.vcf`,
        data: opts.dataAsBytes ? new TextEncoder().encode(text) : text,
      }));
    },
  };
  return (options: CarddavClientOptions) => {
    captured.push(options);
    return client;
  };
}

interface GraphResponse {
  status?: number;
  body?: unknown;
  badJson?: boolean;
}

/** Fake fetch for Graph: serves the queued responses and records every URL and init. */
function fakeGraph(responses: GraphResponse[]) {
  const urls: string[] = [];
  const inits: RequestInit[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(url));
    inits.push(init ?? {});
    const res = responses[urls.length - 1] ?? { status: 200, body: { value: [] } };
    const text = res.badJson ? "{" : JSON.stringify(res.body ?? { value: [] });
    return new Response(text, { status: res.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, urls, inits };
}

function graphContact(displayName: string, address: string, companyName?: string) {
  return {
    id: `g-${displayName}`,
    displayName,
    emailAddresses: [{ name: displayName, address }],
    ...(companyName ? { companyName } : {}),
    bodyPreview: "A note that never crosses the seam",
  };
}

const tokenSource = async () => "tok";

async function findError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  return undefined;
}

describe("contacts", () => {
  test("parseVCard keeps name, emails, org and drops the note", () => {
    const card = vcard([
      "FN:Annabel Reyes",
      "N:Reyes;Annabel;;;",
      // A folded ORG line: the continuation starts with a space.
      "ORG:Example Com",
      " pany;Engineering",
      "EMAIL;TYPE=WORK,VOICE:annabel@example.com",
      "EMAIL;TYPE=HOME:annabel@example.org",
      "NOTE:A very long note about sage",
      "X-LABEL:Casa",
      "URL:https://example.com/a",
    ]);
    const result = parseVCard(card);
    expect(result).toEqual({
      name: "Annabel Reyes",
      emails: ["annabel@example.com", "annabel@example.org"],
      org: "Example Company",
    });
    const json = JSON.stringify(result);
    expect(json).not.toInclude("A very long note");
    expect(json).not.toInclude("Casa");
    expect(json).not.toInclude("https://example.com");
    // Without FN the N property gives "given family".
    expect(parseVCard(vcard(["N:Reyes;Annabel;;;", "EMAIL:a@example.com"]))).toEqual({
      name: "Annabel Reyes",
      emails: ["a@example.com"],
    });
    // No name or no email means the card is not usable.
    expect(parseVCard(vcard(["EMAIL:a@example.com"]))).toBeNull();
    expect(parseVCard(vcard(["FN:Sage"]))).toBeNull();
  });

  test("carddav find matches by name", async () => {
    const captured: CarddavClientOptions[] = [];
    const session = await openCarddavSession(CREDS, PRESET, {
      createClient: fakeDavClient(
        {
          cardsByBook: {
            [BOOK.url]: [
              vcard(["FN:Ann Abara", "EMAIL:ann@example.com"]),
              vcard(["FN:Annabel Reyes", "EMAIL:annabel@example.com"]),
              vcard(["FN:Bob Marlowe", "EMAIL:bob@example.com"]),
            ],
          },
        },
        captured,
      ),
    });
    const rows = await session.find("ann");
    expect(rows.map((r) => r.id)).toEqual(["c1", "c2"]);
    expect(rows.map((r) => r.name)).toEqual(["Ann Abara", "Annabel Reyes"]);
    expect(await session.find("   ")).toEqual([]);
    expect(await session.find("")).toEqual([]);
    expect(CONTACTS_FIND_MAX).toBe(25);
  });

  test("carddav password and oauth auth", async () => {
    const captured: CarddavClientOptions[] = [];
    const session = await openCarddavSession(CREDS, PRESET, {
      createClient: fakeDavClient({ cardsByBook: {} }, captured),
    });
    expect(await session.find("nobody")).toEqual([]);
    expect(captured.length).toBe(1);
    expect(captured[0]?.serverUrl).toBe(PRESET.serverUrl);
    expect(captured[0]?.user).toBe(CREDS.user);
    expect(captured[0]?.secret).toBe(CREDS.secret);

    const oauthCaptured: CarddavClientOptions[] = [];
    const oauth = await openCarddavSession(CREDS, PRESET, {
      createClient: fakeDavClient({ cardsByBook: {} }, oauthCaptured),
      tokenSource,
    });
    expect(await oauth.find("nobody")).toEqual([]);
    expect(oauthCaptured[0]?.tokenSource).toBe(tokenSource);
    expect(oauthCaptured[0]?.secret).toBeUndefined();
    expect(JSON.stringify(oauthCaptured)).not.toInclude(CREDS.secret);

    // Presets: three known servers, and "other" brings its own URL.
    expect(ICLOUD_CARDDAV_PRESET.serverUrl).toBe("https://contacts.icloud.com");
    expect(FASTMAIL_CARDDAV_PRESET.serverUrl).toBe("https://carddav.fastmail.com/dav/");
    expect(GOOGLE_CARDDAV_PRESET.serverUrl).toBe("https://www.googleapis.com/.well-known/carddav");
    expect(carddavPresetFor("icloud")).toEqual(ICLOUD_CARDDAV_PRESET);
    expect(carddavPresetFor("fastmail")).toEqual(FASTMAIL_CARDDAV_PRESET);
    expect(carddavPresetFor("google")).toEqual(GOOGLE_CARDDAV_PRESET);
    expect(carddavPresetFor("other")).toBeNull();
  });

  test("carddav failure kinds carry no server text", async () => {
    const captured: CarddavClientOptions[] = [];
    const unauthorised = await openCarddavSession(CREDS, PRESET, {
      createClient: fakeDavClient(
        { loginError: Object.assign(new Error("SECRET-TOKEN-123 server said no"), { status: 401 }) },
        captured,
      ),
    });
    const caught = await findError(unauthorised.find("ann"));
    expect(caught).toBeInstanceOf(ContactsError);
    const cerr = caught as ContactsError;
    expect(cerr.kind).toBe("not_connected");
    expect(cerr.message).toBe("not_connected");
    expect(JSON.stringify(cerr)).not.toInclude("SECRET");

    const plain = await openCarddavSession(CREDS, PRESET, {
      createClient: fakeDavClient({ loginError: new Error("SECRET-TOKEN-123 server said no") }, captured),
    });
    const other = await findError(plain.find("ann"));
    expect((other as ContactsError).kind).toBe("failed");
    expect((other as ContactsError).message).toBe("failed");
    expect(JSON.stringify(other)).not.toInclude("SECRET");
  });

  test("graph find maps and caps", async () => {
    const contacts = Array.from({ length: 30 }, (_unused, i) =>
      graphContact(`Ann ${String(i + 1).padStart(2, "0")}`, `ann${i + 1}@example.com`, "Example"),
    );
    const { fetchImpl, urls, inits } = fakeGraph([{ status: 200, body: { value: contacts } }]);
    const session = await openGraphContactsSession({ tokenSource, fetch: fetchImpl });
    const rows = await session.find("a");
    expect(rows.length).toBeLessThanOrEqual(25);
    expect(rows.length).toBe(CONTACTS_FIND_MAX);
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 25 }, (_unused, i) => `c${i + 1}`));
    expect(rows[0]).toEqual({ id: "c1", name: "Ann 01", emails: ["ann1@example.com"], org: "Example" });
    expect(urls[0]?.startsWith("https://graph.microsoft.com/v1.0/me/contacts")).toBe(true);
    expect((inits[0]?.headers as Record<string, string>)?.Authorization).toBe("Bearer tok");

    // An apostrophe reaches Graph doubled and encoded, never as a raw quote.
    await session.find("o'brien");
    const url = urls[1] ?? "";
    expect(url).not.toInclude("'");
    expect(decodeURIComponent(url)).toInclude("startswith(displayName,'o''brien')");
  });

  test("graph failure kinds", async () => {
    const unauthorized = await openGraphContactsSession({
      tokenSource,
      fetch: fakeGraph([{ status: 401, body: {} }]).fetchImpl,
    });
    const denied = await openGraphContactsSession({
      tokenSource,
      fetch: fakeGraph([{ status: 403, body: {} }]).fetchImpl,
    });
    const server = await openGraphContactsSession({
      tokenSource,
      fetch: fakeGraph([{ status: 500, body: {} }]).fetchImpl,
    });
    const broken = await openGraphContactsSession({
      tokenSource,
      fetch: fakeGraph([{ status: 200, badJson: true }]).fetchImpl,
    });
    const aborting = (async () => {
      throw new Error("The socket was aborted by tok-live");
    }) as unknown as typeof fetch;
    const aborted = await openGraphContactsSession({ tokenSource, fetch: aborting });

    const cases: [Promise<unknown>, ContactsFailureKind][] = [
      [unauthorized.find("sage"), "not_connected"],
      [denied.find("sage"), "not_connected"],
      [server.find("sage"), "failed"],
      [broken.find("sage"), "failed"],
      [aborted.find("sage"), "timed_out"],
    ];
    for (const [promise, kind] of cases) {
      const err = (await findError(promise)) as ContactsError;
      expect(err).toBeInstanceOf(ContactsError);
      expect(err.kind).toBe(kind);
      expect(err.message).toBe(kind);
      expect(err.message).not.toInclude("tok");
    }
    expect(GRAPH_CONTACTS_SCOPES).toEqual(["offline_access", "Contacts.Read"]);
    expect(graphContactsScopes()).toEqual(["offline_access", "Contacts.Read"]);
  });

  test("graph ignores a nextLink to another origin", async () => {
    const offOrigin = fakeGraph([
      { status: 200, body: { value: [graphContact("Ann Abara", "ann@example.com")], "@odata.nextLink": "https://evil.example.com/x" } },
      { status: 200, body: { value: [graphContact("Ada Nova", "ada@example.com")] } },
    ]);
    const offOriginSession = await openGraphContactsSession({ tokenSource, fetch: offOrigin.fetchImpl });
    const rows = await offOriginSession.find("a");
    expect(rows.map((r) => r.name)).toEqual(["Ann Abara"]);
    expect(offOrigin.urls.length).toBe(1);
    expect(offOrigin.urls.some((u) => u.includes("evil.example.com"))).toBe(false);

    const onOrigin = fakeGraph([
      {
        status: 200,
        body: {
          value: [graphContact("Ann Abara", "ann@example.com")],
          "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/contacts?$skip=1",
        },
      },
      { status: 200, body: { value: [graphContact("Ada Nova", "ada@example.com")] } },
    ]);
    const onOriginSession = await openGraphContactsSession({ tokenSource, fetch: onOrigin.fetchImpl });
    const paged = await onOriginSession.find("a");
    expect(paged.map((r) => r.name)).toEqual(["Ann Abara", "Ada Nova"]);
    expect(onOrigin.urls.length).toBe(2);
  });

  test("matchesName", () => {
    const cases: [string, string, boolean][] = [
      ["ann", "Ann Abara", true],
      ["ANN  abara", "Ann Abara", true],
      ["abara ann", "Ann Abara", true],
      ["bo", "Bob Marlowe", true],
      ["marlow", "Bob Marlowe", true],
      ["sa", "Bob Marlowe", false],
      ["", "Ann Abara", false],
      ["ann", "   ", false],
    ];
    for (const [query, name, expected] of cases) {
      expect(matchesName(query, name)).toBe(expected);
    }
  });
});

describe("contacts session factory", () => {
  test("stub: factory and verb land in A2", async () => {
    const mod = (await import("./sessions")) as Record<string, unknown>;
    expect(typeof mod.openContactsSessionFor).toBe("function");
  });

  // The shared schema cannot list this table yet (the dispatcher generates that migration), so guarantee it here.
  db.run(sql`CREATE TABLE IF NOT EXISTS linked_accounts (
    id text primary key not null,
    person_id text not null references people(id),
    provider text not null,
    account text not null,
    label text,
    auth text not null,
    verbs text not null,
    granted_scopes text default '[]' not null,
    status text not null,
    expires_at text,
    last_checked_at text,
    secret_encrypted text not null,
    created_at text not null,
    revoked_at text,
    provenance text not null,
    hlc text not null,
    updated_at text not null
  )`);

  const APP_CANARY = "app" + "-canary-pw-7c55";

  /** A person row for the secretFor tests; secretFor reads the store, so these opens need a live row. */
  function person(): { id: string } {
    const id = newPersonId();
    const at = new Date().toISOString();
    db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
    return { id };
  }

  /** A wire record shaped like LinkedAccountWire; overwrites replace the defaults. */
  function wireAccount(over: { id: string; provider: string; auth: "password" | "oauth" }): LinkedAccountWire {
    return {
      id: over.id, person_id: "person-1", provider: over.provider, account: "sage@example.com",
      auth: over.auth, verbs: ["contacts_read"], granted_scopes: [], status: "active",
      expires_at: null, last_checked_at: null, provenance: "test", hlc: "h-1",
    };
  }

  interface CarddavCall { creds: { user: string; secret: string }; preset: CarddavPreset; deps?: { tokenSource?: TokenSource } }
  interface GraphCall { deps: GraphContactsSessionDeps }

  function fakeContactsSession(): ContactsSession {
    return { async find() { return []; }, async close() {} };
  }

  /** Recording fakes for both contacts adapters; exactly one of the two is expected per open. */
  function contactFakes(overrides: { openCarddav?: SessionDeps["openCarddav"]; openGraphContacts?: SessionDeps["openGraphContacts"] } = {}) {
    const carddav: CarddavCall[] = [];
    const graph: GraphCall[] = [];
    const deps: SessionDeps = {
      openCarddav: overrides.openCarddav ?? (async (creds, preset, d) => {
        carddav.push({ creds, preset, ...(d?.tokenSource ? { deps: { tokenSource: d.tokenSource } } : {}) });
        return fakeContactsSession();
      }),
      openGraphContacts: overrides.openGraphContacts ?? (async (d) => {
        graph.push({ deps: d });
        return fakeContactsSession();
      }),
    };
    return { deps, carddav, graph };
  }

  test("microsoft opens the Graph fake with a tokenSource and no secret", async () => {
    const f = contactFakes();
    const account = wireAccount({ id: "la-ms", provider: "microsoft", auth: "oauth" });
    const session = await openContactsSessionFor({ id: "person-1" }, account, "contacts_read", { deps: f.deps });
    expect(session).toBeDefined();
    expect(f.graph).toHaveLength(1);
    expect(f.carddav).toHaveLength(0);
    expect(typeof f.graph[0]!.deps.tokenSource).toBe("function");
    // The Graph open takes only a token source: no credential object rides along.
    expect(Object.keys(f.graph[0]!.deps)).toEqual(["tokenSource"]);
  });

  test("google opens the CardDAV fake with the Google preset and a tokenSource", async () => {
    const f = contactFakes();
    const account = wireAccount({ id: "la-g", provider: "google", auth: "oauth" });
    await openContactsSessionFor({ id: "person-1" }, account, "contacts_read", { deps: f.deps });
    expect(f.carddav).toHaveLength(1);
    expect(f.carddav[0]!.preset).toEqual(GOOGLE_CARDDAV_PRESET);
    expect(f.carddav[0]!.creds.secret).toBe(""); // an oauth row passes an empty secret
    expect(typeof f.carddav[0]!.deps?.tokenSource).toBe("function");
  });

  test("icloud password opens the CardDAV fake with the iCloud preset and the stored secret", async () => {
    // secretFor reads the store, so this follows providerWire.test.ts: a live person and a live linked row.
    const p = person();
    try {
      const account = linkAccount(p.id, {
        provider: "icloud", account: "sage@icloud.example", auth: "password",
        verbs: ["contacts_read"], secret: APP_CANARY, provenance: "test",
      });
      const f = contactFakes();
      await openContactsSessionFor(p, account, "contacts_read", { deps: f.deps });
      expect(f.carddav).toHaveLength(1);
      expect(f.carddav[0]!.preset).toEqual(ICLOUD_CARDDAV_PRESET);
      expect(f.carddav[0]!.creds.secret).toBe(APP_CANARY);
      expect(f.carddav[0]!.deps?.tokenSource).toBeUndefined();
      expect(JSON.stringify(f.carddav.map((c) => c.creds.user))).not.toInclude(APP_CANARY);
    } finally {
      db.delete(linkedAccounts).where(eq(linkedAccounts.personId, p.id)).run();
      db.delete(people).where(eq(people.id, p.id)).run();
    }
  });

  test("other provider and a provider/auth mismatch say not_connected", async () => {
    const f = contactFakes();
    const other = wireAccount({ id: "la-o", provider: "other", auth: "password" });
    const otherErr = (await findError(openContactsSessionFor({ id: "person-1" }, other, "contacts_read", { deps: f.deps }))) as ContactsError;
    expect(otherErr).toBeInstanceOf(ContactsError);
    expect(otherErr.kind).toBe("not_connected");

    const mismatch = wireAccount({ id: "la-x", provider: "google", auth: "password" });
    const mismatchErr = (await findError(openContactsSessionFor({ id: "person-1" }, mismatch, "contacts_read", { deps: f.deps }))) as ContactsError;
    expect(mismatchErr).toBeInstanceOf(ContactsError);
    expect(mismatchErr.kind).toBe("not_connected");
    expect(f.carddav).toHaveLength(0);
    expect(f.graph).toHaveLength(0);
  });

  test("an adapter error crossing the seam keeps only a kind, never provider text", async () => {
    const f = contactFakes({ openCarddav: async () => { throw new Error("the server refused tok-live TOKEN-XYZ"); } });
    const account = wireAccount({ id: "la-g2", provider: "google", auth: "oauth" });
    const err = (await findError(openContactsSessionFor({ id: "person-1" }, account, "contacts_read", { deps: f.deps }))) as ContactsError;
    expect(err).toBeInstanceOf(ContactsError);
    expect(err.message).toBe("failed");
    expect(err.message).not.toInclude("TOKEN-XYZ");
    expect(JSON.stringify(err)).not.toInclude("TOKEN-XYZ");
  });

  test("scopes for contacts_read ride the existing builders", () => {
    expect(googleScopes(["contacts_read"])).toContain("https://www.googleapis.com/auth/carddav");
    expect(googleScopes(["contacts_read"])).not.toContain("https://mail.google.com/");
    expect(googleScopes(["calendar_read", "contacts_read"])).toEqual([
      "https://www.googleapis.com/auth/calendar", "https://www.googleapis.com/auth/carddav",
    ]);
    expect(microsoftScopes(["contacts_read"])).toContain("Contacts.Read");
    // offline_access appears once even though two builders each name it.
    expect(microsoftScopes(["contacts_read"]).filter((s) => s === "offline_access")).toHaveLength(1);
    expect(microsoftScopes(["mail_read", "contacts_read"])).toEqual(["offline_access", "Mail.Read", "Contacts.Read"]);
    // Existing verbs ask for what they always asked for.
    expect(googleScopes(["mail_read"])).toEqual(["https://mail.google.com/"]);
    expect(microsoftScopes(["mail_read"])).toEqual(["offline_access", "Mail.Read"]);
  });
});
