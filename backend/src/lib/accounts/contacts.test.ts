import { describe, expect, test } from "bun:test";

import {
  CONTACTS_FIND_MAX,
  ContactsError,
  ContactsFailureKind,
  matchesName,
} from "./contactsSession";
import {
  CarddavClientOptions,
  DavContactsClientLike,
  FASTMAIL_CARDDAV_PRESET,
  GOOGLE_CARDDAV_PRESET,
  ICLOUD_CARDDAV_PRESET,
  carddavPresetFor,
  openCarddavSession,
  parseVCard,
} from "./contactsDav";
import { GRAPH_CONTACTS_SCOPES, graphContactsScopes, openGraphContactsSession } from "./graphContacts";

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
