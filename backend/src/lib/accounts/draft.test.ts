/** MAIL-SEND-01b part 1: draft save/delete on the MailSession seam.
 * Fake style follows imap.test.ts and smtp.test.ts. No network, no SMTP touch. */
import { describe, expect, test } from "bun:test";

import {
  ICLOUD_PRESET,
  type ImapFetchedMessage,
  type ImapLike,
  openImapSession,
  type SmtpPreset,
  type SmtpTransportLike,
} from "./imap";
import {
  MailError,
  type OutgoingMail,
  type SendIntentStore,
  type MailSession,
} from "./mailSession";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };
const MAIL: OutgoingMail = { to: ["marlow@example.com"], subject: "lunch note", text: "body line" };

const SMTP_PRESET: SmtpPreset = {
  host: "smtp.example.com",
  port: 587,
  secure: false,
  smtpSavesSent: false,
  sentFolder: "Sent Messages",
};

interface FakeOptions {
  uids?: number[];
  envelopeFrom?: unknown;
  appendThrows?: boolean;
  noMessageDelete?: boolean;
}

interface FakeState {
  appends: { path: string; content: string | Buffer; flags?: string[] }[];
  searches: { path: string; criteria: unknown; opts?: unknown }[];
  deletes: { path: string; uids: number[]; opts?: unknown }[];
}

function makeFake(opts: FakeOptions = {}): { fake: ImapLike; state: FakeState } {
  const state: FakeState = { appends: [], searches: [], deletes: [] };
  const defaultMessage = (uid: number): ImapFetchedMessage => ({
    uid,
    envelope: {
      from: opts.envelopeFrom ?? [{ name: "Marlow", address: `marlow-${uid}@example.com` }],
      subject: `message ${uid}`,
      date: new Date(1700000000000 + uid * 1000),
    },
    flags: [],
  });
  const fake: ImapLike = {
    async connect() {},
    async getMailboxLock() {
      return {};
    },
    async search(name, criteria, searchOpts) {
      state.searches.push({ path: name, criteria, opts: searchOpts });
      return opts.uids ?? [];
    },
    async fetch(_name, uids) {
      const out = new Map<number, ImapFetchedMessage>();
      for (const uid of uids) out.set(uid, defaultMessage(uid));
      return out;
    },
    async fetchOne(_name, uid): Promise<ImapFetchedMessage> {
      return { uid, bodyStructure: [] };
    },
    async download() {
      return { content: Buffer.from("") };
    },
    async append(path, content, flags) {
      if (opts.appendThrows) throw new Error("append refused");
      state.appends.push({ path, content, flags });
      return {};
    },
    async logout() {},
  };
  if (!opts.noMessageDelete) {
    fake.messageDelete = async (path, uids, delOpts) => {
      state.deletes.push({ path, uids, opts: delOpts });
      return {};
    };
  }
  return { fake, state };
}

interface SmtpFixture {
  preset: SmtpPreset;
  intents: SendIntentStore;
  createTransport: () => SmtpTransportLike;
  counts: { sendMail: number; begin: number; settle: number };
}

function makeSmtpFixture(): SmtpFixture {
  const counts = { sendMail: 0, begin: 0, settle: 0 };
  const intents: SendIntentStore = {
    async begin() {
      counts.begin += 1;
    },
    async settle() {
      counts.settle += 1;
    },
  };
  return {
    preset: SMTP_PRESET,
    intents,
    createTransport: () => ({
      async sendMail() {
        counts.sendMail += 1;
        return {};
      },
    }),
    counts,
  };
}

async function expectBadAddress(session: MailSession, mail: OutgoingMail): Promise<void> {
  let thrown: unknown;
  try {
    await session.saveDraft(mail);
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(MailError);
  expect((thrown as MailError).kind).toBe("bad_address");
}

describe("draft save and delete", () => {
  test("saveDraft appends once to Drafts with draft and seen flags", async () => {
    const { fake, state } = makeFake();
    const smtp = makeSmtpFixture();
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake }, smtp);
    const saved = await session.saveDraft(MAIL);

    expect(state.appends).toHaveLength(1);
    const append = state.appends[0]!;
    expect(append.path).toBe("Drafts");
    expect(append.flags).toContain("\\Draft");
    expect(append.flags).toContain("\\Seen");

    const raw = append.content.toString();
    expect(saved.draftId).toMatch(/^<[0-9a-f-]+@example\.com>$/);
    expect(raw).toContain(saved.draftId);
    expect(raw).toContain("lunch note");
    expect(raw).toContain("body line");

    // no SMTP transport touched and no intent store call
    expect(smtp.counts.sendMail).toBe(0);
    expect(smtp.counts.begin).toBe(0);
    expect(smtp.counts.settle).toBe(0);
    await session.close();
  });

  test("saveDraft refuses display-name, comma-list and empty recipients", async () => {
    const { fake, state } = makeFake();
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    await expectBadAddress(session, { to: ["Sage <sage@example.com>"], subject: "s", text: "t" });
    await expectBadAddress(session, { to: ["a@b.c, d@e.f"], subject: "s", text: "t" });
    await expectBadAddress(session, { to: [], subject: "s", text: "t" });
    expect(state.appends).toHaveLength(0);
    await session.close();
  });

  test("deleteDraft searches Drafts by message-id header then deletes the uids", async () => {
    const { fake, state } = makeFake({ uids: [7, 9] });
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    await session.deleteDraft("<abc-123@example.com>");

    expect(state.searches).toHaveLength(1);
    const search = state.searches[0]!;
    expect(search.path).toBe("Drafts");
    expect(search.criteria).toEqual({ header: { "message-id": "<abc-123@example.com>" } });
    expect(search.opts).toEqual({ all: true });

    expect(state.deletes).toHaveLength(1);
    const del = state.deletes[0]!;
    expect(del.path).toBe("Drafts");
    expect(del.uids).toEqual([7, 9]);
    expect(del.opts).toEqual({ uid: true });
    await session.close();
  });

  test("saveDraft returns the stable Message-ID that deleteDraft can find", async () => {
    const { fake, state } = makeFake({ uids: [23] });
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    const saved = await session.saveDraft(MAIL);
    await session.deleteDraft(saved.draftId);

    expect(state.appends).toHaveLength(1);
    expect(state.appends[0]!.content.toString()).toContain(saved.draftId);
    expect(state.searches).toEqual([{ path: "Drafts", criteria: { header: { "message-id": saved.draftId } }, opts: { all: true } }]);
    expect(state.deletes).toEqual([{ path: "Drafts", uids: [23], opts: { uid: true } }]);
    await session.close();
  });

  test("deleteDraft with no match resolves and does not call messageDelete", async () => {
    const { fake, state } = makeFake({ uids: [] });
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    await session.deleteDraft("<gone@example.com>");
    expect(state.searches).toHaveLength(1);
    expect(state.deletes).toHaveLength(0);
    await session.close();
  });

  test("search rows carry a bare address only when it passes checkAddress", async () => {
    const good = makeFake({ uids: [10], envelopeFrom: [{ name: "Sage", address: "sage@example.com" }] });
    const sessionGood = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => good.fake });
    const rowsGood = await sessionGood.search({});
    expect(rowsGood).toHaveLength(1);
    expect(rowsGood[0]!.address).toBe("sage@example.com");
    expect(rowsGood[0]!.from).toBe("Sage <sage@example.com>");
    await sessionGood.close();

    const bad = makeFake({ uids: [11], envelopeFrom: [{ name: "Sage", address: "Sage <sage@example.com>" }] });
    const sessionBad = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => bad.fake });
    const rowsBad = await sessionBad.search({});
    expect(rowsBad).toHaveLength(1);
    expect(Object.keys(rowsBad[0]!).includes("address")).toBe(false);
    await sessionBad.close();
  });

  test("an iCloud-preset session saves drafts to Drafts", async () => {
    const { fake, state } = makeFake();
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake });
    await session.saveDraft(MAIL);
    expect(state.appends).toHaveLength(1);
    expect(state.appends[0]!.path).toBe("Drafts");
    await session.close();
  });
});
