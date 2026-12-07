/** MAIL-SEND-01a: SMTP send tests. One real localhost STARTTLS round trip with
 * smtp-server plus injected-fake cases. Fake style follows imap.test.ts. */
import { describe, expect, test } from "bun:test";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";

import {
  ICLOUD_PRESET,
  type ImapBodyNode,
  type ImapFetchedMessage,
  type ImapLike,
  type SmtpPreset,
  type SmtpTransportLike,
  createSmtpTransport,
  openImapSession,
} from "./imap";
import {
  MailError,
  type OutgoingMail,
  type SendIntent,
  type SendIntentStore,
  checkAddress,
} from "./mailSession";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };
const MAIL: OutgoingMail = { to: ["marlow@example.com"], subject: "lunch note", text: "body line" };

interface FakeOptions {
  appendThrows?: boolean;
}

interface FakeState {
  appends: { path: string; content: string | Buffer; flags?: string[] }[];
}

function makeFake(opts: FakeOptions = {}): { fake: ImapLike; state: FakeState } {
  const state: FakeState = { appends: [] };
  const defaultMessage = (uid: number): ImapFetchedMessage => ({ uid, envelope: {}, flags: [] });
  const fake: ImapLike = {
    async connect() {},
    async getMailboxLock() {
      return {};
    },
    async search() {
      return [];
    },
    async fetch(_name, uids) {
      const out = new Map<number, ImapFetchedMessage>();
      for (const uid of uids) out.set(uid, defaultMessage(uid));
      return out;
    },
    async fetchOne(_name, uid): Promise<ImapFetchedMessage> {
      return { uid, bodyStructure: [] as ImapBodyNode[] };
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
  return { fake, state };
}

interface IntentsFixture {
  store: SendIntentStore;
  records: string[];
  begun: Map<string, SendIntent>;
}

function makeIntents(onBegin?: (intent: SendIntent) => void): IntentsFixture {
  const records: string[] = [];
  const begun = new Map<string, SendIntent>();
  const store: SendIntentStore = {
    async begin(intent) {
      records.push("begin");
      begun.set(intent.id, intent);
      onBegin?.(intent);
    },
    async settle(id, outcome) {
      records.push(`settle:${outcome}`);
    },
  };
  return { store, records, begun };
}

interface TransportFixture {
  transport: SmtpTransportLike;
  calls: number;
  lastRaw?: Buffer;
}

function makeTransport(failWith?: (calls: number) => unknown, hook?: () => void): TransportFixture {
  const fixture: TransportFixture = {
    calls: 0,
    transport: {
      async sendMail(msg) {
        fixture.calls += 1;
        fixture.lastRaw = msg.raw;
        const err = failWith?.(fixture.calls);
        if (err !== undefined) throw err;
        hook?.();
        return {};
      },
    },
  };
  return fixture;
}

async function openSession(options: {
  intents?: IntentsFixture;
  transport?: TransportFixture;
  smtpPreset?: Partial<SmtpPreset>;
  appendThrows?: boolean;
  withSmtp?: boolean;
}): Promise<{
  session: Awaited<ReturnType<typeof openImapSession>>;
  intents: IntentsFixture;
  transport: TransportFixture;
  fakeState: FakeState;
}> {
  const intents = options.intents ?? makeIntents();
  const transport = options.transport ?? makeTransport();
  const { fake, state } = makeFake({ appendThrows: options.appendThrows });
  const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake }, options.withSmtp === false
    ? undefined
    : {
        preset: {
          host: "smtp.example.com",
          port: 587,
          secure: false,
          smtpSavesSent: false,
          sentFolder: "Sent Messages",
          ...options.smtpPreset,
        },
        intents: intents.store,
        createTransport: () => transport.transport,
      });
  return { session, intents, transport, fakeState: state };
}

async function captureRejection(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new Error("expected a rejection");
}

describe("smtp send", () => {
  test("real STARTTLS: auth after upgrade, raw bytes appended to Sent", async () => {
    const seen: { secureAtAuth?: boolean; data?: Buffer } = {};
    const server = new SMTPServer({
      secure: false,
      authOptional: false,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onData(stream: any, _session: unknown, callback: (err?: Error | null) => void) {
        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => {
          seen.data = Buffer.concat(chunks);
          callback();
        });
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onAuth(auth: any, session: any, callback: (err?: Error | null, credentials?: any) => void) {
        if (auth.username === CREDS.user && auth.password === CREDS.secret) {
          seen.secureAtAuth = session.secure === true;
          callback(null, { user: String(auth.username) });
        } else {
          callback(new Error("credentials rejected"));
        }
      },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.server.address() as AddressInfo).port;
    const intents = makeIntents();
    const { fake, state } = makeFake();
    const handedOver: Buffer[] = [];
    try {
      const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake }, {
        preset: {
          host: "127.0.0.1",
          port,
          secure: false,
          smtpSavesSent: false,
          sentFolder: "Sent Messages",
          rejectUnauthorized: false,
        },
        intents: intents.store,
        createTransport: (preset, creds) => {
          const real = createSmtpTransport(preset, creds);
          return {
            async sendMail(msg) {
              handedOver.push(msg.raw);
              return real.sendMail(msg);
            },
          };
        },
      });
      const result = await session.send(MAIL);
      expect(seen.secureAtAuth).toBe(true);
      const wireText = seen.data?.toString() ?? "";
      expect(wireText).toContain(result.messageId);
      expect(wireText).toContain("Subject: lunch note");
      expect(wireText).toContain("body line");
      expect(intents.records).toEqual(["begin", "settle:sent"]);
      expect(state.appends).toHaveLength(1);
      const appended = state.appends[0]!;
      expect(appended.path).toBe("Sent Messages");
      expect(Buffer.from(appended.content as Buffer).equals(handedOver[0]!)).toBe(true);
      expect(result.sentCopy).toBe("appended");
      await session.close();
    } finally {
      (server.server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("a quoted address is refused", async () => {
    const intents = makeIntents();
    const transport = makeTransport();
    const { session } = await openSession({ intents, transport });
    const bad = [
      '"a b"@example.com',
      "Sage <sage@example.com>",
      "a@b.c, d@e.f",
      "x@example.com\r\nBcc: y@example.com",
    ];
    for (const addr of bad) {
      const err = await captureRejection(() => session.send({ to: [addr], subject: "s", text: "t" }));
      expect(err).toBeInstanceOf(MailError);
      expect((err as MailError).kind).toBe("bad_address");
    }
    expect(transport.calls).toBe(0);
    expect(intents.records).toEqual([]);
    await session.close();
  });

  test("no Sent append when the preset says smtp_saves_sent", async () => {
    const { session, transport, fakeState } = await openSession({
      smtpPreset: { smtpSavesSent: true },
    });
    const result = await session.send(MAIL);
    expect(fakeState.appends).toHaveLength(0);
    expect(result.sentCopy).toBe("server_saved");
    expect(transport.calls).toBe(1);
    await session.close();
  });

  test("intent is written before sending", async () => {
    const order: string[] = [];
    const intents = makeIntents();
    intents.records.length = 0;
    const store: SendIntentStore = {
      async begin(intent) {
        order.push("begin");
        intents.begun.set(intent.id, intent);
      },
      async settle(_id, outcome) {
        order.push(`settle:${outcome}`);
      },
    };
    const transport: SmtpTransportLike = {
      async sendMail() {
        order.push("send");
        // the begin record must already be in the store when the transport runs
        expect(intents.begun.size).toBe(1);
        return {};
      },
    };
    const { fake, state } = makeFake();
    const session = await openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => fake }, {
      preset: { host: "smtp.example.com", port: 587, secure: false, smtpSavesSent: false, sentFolder: "Sent Messages" },
      intents: store,
      createTransport: () => transport,
    });
    await session.send(MAIL);
    expect(order).toEqual(["begin", "send", "settle:sent"]);
    expect(state.appends).toHaveLength(1);
    await session.close();
  });

  test("a failure after DATA is unknown, never resent", async () => {
    const intents = makeIntents();
    const socketErr = Object.assign(new Error("Connection closed"), { command: "DATA" });
    (socketErr as { code?: string }).code = "ESOCKET";
    const transport = makeTransport(() => socketErr);
    const { session, fakeState } = await openSession({ intents, transport });
    const err = await captureRejection(() => session.send(MAIL));
    expect(err).toBeInstanceOf(MailError);
    expect((err as MailError).kind).toBe("unknown_outcome");
    expect(intents.records).toEqual(["begin", "settle:unknown"]);
    expect(transport.calls).toBe(1);
    expect(fakeState.appends).toHaveLength(0);
    await session.close();
  });

  test("auth failure is not_connected and settles failed", async () => {
    const intents = makeIntents();
    const authErr = Object.assign(new Error("Username and Password not accepted at mx.example.com"), {
      code: "EAUTH",
    });
    const transport = makeTransport(() => authErr);
    const { session } = await openSession({ intents, transport });
    const err = await captureRejection(() => session.send(MAIL));
    expect(err).toBeInstanceOf(MailError);
    const mailError = err as MailError;
    expect(mailError.kind).toBe("not_connected");
    expect(mailError.message).toBe("not_connected");
    expect(mailError.message).not.toContain(CREDS.secret);
    expect(mailError.message).not.toContain("mx.example.com");
    expect(intents.records).toEqual(["begin", "settle:failed"]);
    await session.close();
  });

  test("append failure still reports sent", async () => {
    const intents = makeIntents();
    const { session } = await openSession({ intents, appendThrows: true });
    const result = await session.send(MAIL);
    expect(result.sentCopy).toBe("append_failed");
    expect(intents.records).toEqual(["begin", "settle:sent"]);
    await session.close();
  });

  test("checkAddress accepts bare addresses and refuses the rest", () => {
    expect(checkAddress("sage@example.com")).toBe("sage@example.com");
    expect(checkAddress("a.b+c@sub.example.com")).toBe("a.b+c@sub.example.com");
    for (const bad of ["a..b@example.com", "@example.com", "a@b", "a@@b.c"]) {
      let threw = false;
      try {
        checkAddress(bad);
      } catch (err) {
        threw = true;
        expect(err).toBeInstanceOf(MailError);
        expect((err as MailError).kind).toBe("bad_address");
      }
      expect(threw).toBe(true);
    }
  });
});
