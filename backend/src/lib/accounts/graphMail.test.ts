import { expect, test } from "bun:test";
import { GRAPH_BASE, graphScopes, microsoftTokenSource, openGraphMailSession, type GraphMailSession } from "./graphMail";
import { MailError, type MailRow, type SendIntent, type SendIntentStore, type SendOutcome, type TokenSource } from "./mailSession";
import { OAuthError } from "./oauth";

const TOKEN = "GRAPH-TOKEN-CANARY";
const BODY_TEXT = "GRAPH-BODY-TEXT-CANARY";
const CREDS = { user: "sage@example.com", secret: "" };

interface GraphCall { url: string; method: string; headers: Record<string, string>; body: string | null }
type GraphHandler = (call: GraphCall, index: number) => Response;
interface Fake { calls: GraphCall[]; fetch: typeof fetch }

function reply(status: number, body?: unknown): Response {
  if (body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function fakeGraph(handler: GraphHandler): Fake {
  const calls: GraphCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : (input as Request).url);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(new Headers(init?.headers ?? {}).entries());
    const call: GraphCall = { url, method, headers, body: init?.body === undefined ? null : String(init.body) };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as unknown as typeof fetch;
  return { calls, fetch: fetchImpl };
}

function queued(...replies: Response[]): GraphHandler {
  return (_call, index) => replies[Math.min(index, replies.length - 1)]!;
}

function message(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, subject: `Topic ${id}`, receivedDateTime: "2026-02-01T08:00:00.000Z", isRead: false,
    from: { emailAddress: { address: "marlow@example.com", name: "Marlow" } }, ...over };
}

function countingToken(): { source: TokenSource; count: () => number } {
  let n = 0;
  return { source: async () => { n += 1; return TOKEN; }, count: () => n };
}

async function failure(promise: Promise<unknown>): Promise<MailError> {
  try { await promise; } catch (err) { return err as MailError; }
  throw new Error("expected a MailError, none was thrown");
}

function intentStore(): SendIntentStore & { begun: SendIntent[]; settled: { id: string; outcome: SendOutcome }[] } {
  const store = {
    begun: [] as SendIntent[],
    settled: [] as { id: string; outcome: SendOutcome }[],
    async begin(intent: SendIntent) { store.begun.push(intent); },
    async settle(id: string, outcome: SendOutcome) { store.settled.push({ id, outcome }); },
  };
  return store;
}

function query(url: string): URL["searchParams"] { return new URL(url).searchParams; }

test("search builds $filter, maps rows and asks for a token per request", async () => {
  const fake = fakeGraph(queued(
    reply(200, { value: [message("graph-1"), message("graph-2", { isRead: true, from: { emailAddress: { address: "nova@example.com" } } })] }),
    reply(200, { value: [] }),
    reply(200, { value: [{ id: "graph-1" }], uniqueBody: { content: "hello" } }),
  ));
  const token = countingToken();
  const session = await openGraphMailSession(CREDS, { tokenSource: token.source, fetch: fake.fetch });
  const rows: MailRow[] = await session.search({ from: "sage o'brien", subject: "lunch", since: "2026-01-02", before: "2026-02-03T00:00:00.000Z", unread: true });
  const call = fake.calls[0]!;
  expect(call.url.startsWith(GRAPH_BASE)).toBe(true);
  expect(new URL(call.url).host).toBe("graph.microsoft.com");
  expect(call.method).toBe("GET");
  expect(call.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
  const params = query(call.url);
  expect(params.get("$top")).toBe("50");
  expect(params.get("$orderby")).toBe("receivedDateTime desc");
  expect(params.get("$select")).toBe("id,subject,from,receivedDateTime,isRead,bodyPreview");
  expect(params.get("$filter")).toBe(
    "from/emailAddress/address eq 'sage o''brien' and contains(subject,'lunch') and receivedDateTime ge 2026-01-02T00:00:00.000Z and receivedDateTime lt 2026-02-03T00:00:00.000Z and isRead eq false",
  );
  expect(rows.map((r) => r.id)).toEqual(["m1", "m2"]);
  expect(rows[0]!.from).toBe("Marlow <marlow@example.com>");
  expect(rows[1]!.from).toBe("nova@example.com");
  expect(rows[0]!.unread).toBe(true);
  expect(rows[1]!.unread).toBe(false);
  expect(token.count()).toBe(1);
  await session.search({ text: 'say "hi"' });
  const tp = query(fake.calls[1]!.url);
  expect(tp.get("$search")).toBe('"say hi"');
  expect(tp.get("$orderby")).toBeNull();
  await session.read("m1");
  expect(token.count()).toBe(3);
  const before = fake.calls.length;
  expect((await failure(session.search({ since: "not-a-date" }))).kind).toBe("failed");
  expect(fake.calls.length).toBe(before);
  await session.close();
});

test("read prefers a text body, caps bytes and offsets output", async () => {
  const fake = fakeGraph(() => reply(200, { value: [{ id: "graph-1" }], uniqueBody: { content: "abcdefghij" } }));
  const session = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: fake.fetch });
  await session.search({});
  const first = await session.read("m1", { maxBytes: 4 });
  expect(first.text).toBe("abcd");
  const call = fake.calls[1]!;
  expect(call.url.startsWith(`${GRAPH_BASE}/me/messages/graph-1?`)).toBe(true);
  expect(query(call.url).get("$select")).toBe("body,uniqueBody");
  expect(call.headers["prefer"]).toBe('outlook.body-content-type="text"');

  const accented = fakeGraph(() => reply(200, { value: [{ id: "graph-1" }], uniqueBody: { content: "\u00e9\u00e9\u00e9\u00e9" } }));
  const accentSession = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: accented.fetch });
  await accentSession.search({});
  expect((await accentSession.read("m1", { maxBytes: 5 })).text).toBe("\u00e9\u00e9");
  await accentSession.close();

  const long = fakeGraph(() => reply(200, { value: [{ id: "graph-1" }], body: { content: `${"x".repeat(7000)}${BODY_TEXT}` } }));
  const longSession = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: long.fetch });
  await longSession.search({});
  const capped = await longSession.read("m1");
  expect(capped.text.length).toBe(6000);
  expect(capped.truncated).toBe(true);
  const offset = await longSession.read("m1", { offset: 7500 });
  expect(offset.text).toBe("");
  expect(offset.truncated).toBe(false);
  await longSession.close();

  const before = fake.calls.length;
  const err = await failure(session.read("m9"));
  expect(err).toBeInstanceOf(MailError);
  expect(err.kind).toBe("failed");
  expect(fake.calls.length).toBe(before);
  await session.close();
});

test("drafts post a message, refuse bad addresses locally and delete quietly", async () => {
  const fake = fakeGraph(queued(reply(201, { id: "draft-1" }), reply(404, { error: { message: BODY_TEXT } })));
  const session = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: fake.fetch });
  const draft = await session.saveDraft({ to: ["marlow@example.com"], subject: "hi\nthere", text: "body" });
  expect(draft.draftId).toBe("draft-1");
  const call = fake.calls[0]!;
  expect(call.method).toBe("POST");
  expect(call.url).toBe(`${GRAPH_BASE}/me/messages`);
  expect(JSON.parse(call.body!)).toEqual({ subject: "hi there", body: { contentType: "Text", content: "body" }, toRecipients: [{ emailAddress: { address: "marlow@example.com" } }] });
  await session.deleteDraft("draft-1");
  expect(fake.calls[1]!.method).toBe("DELETE");
  expect(fake.calls[1]!.url).toBe(`${GRAPH_BASE}/me/messages/draft-1`);
  expect((await failure(session.saveDraft({ to: [], subject: "hi", text: "body" }))).kind).toBe("bad_address");
  expect((await failure(session.saveDraft({ to: ["not-an-address"], subject: "hi", text: "body" }))).kind).toBe("bad_address");
  expect(fake.calls.length).toBe(2);
  await session.close();
});

test("send posts to /me/sendMail once, saves nothing itself and settles the intent", async () => {
  const fake = fakeGraph(queued(reply(202), reply(500, { error: { message: BODY_TEXT } })));
  const store = intentStore();
  const session = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: fake.fetch, intents: store });
  const result = await session.send({ to: ["marlow@example.com"], subject: "hi", text: "there" });
  const call = fake.calls[0]!;
  expect(call.url).toBe(`${GRAPH_BASE}/me/sendMail`);
  expect(call.method).toBe("POST");
  const payload = JSON.parse(call.body!);
  expect(payload.saveToSentItems).toBe(true);
  expect(payload.message.toRecipients).toEqual([{ emailAddress: { address: "marlow@example.com" } }]);
  expect(result.sentCopy).toBe("server_saved");
  expect(store.begun).toHaveLength(1);
  expect(store.begun[0]!.from).toBe("sage@example.com");
  expect(store.begun[0]!.to).toEqual(["marlow@example.com"]);
  expect(store.begun[0]!.messageId).toInclude("@");
  expect(store.settled).toEqual([{ id: store.begun[0]!.id, outcome: "sent" }]);
  const serverDown = await failure(session.send({ to: ["marlow@example.com"], subject: "hi", text: "there" }));
  expect(serverDown.kind).toBe("unknown_outcome");
  expect(store.settled[1]).toEqual({ id: store.begun[1]!.id, outcome: "unknown" });
  expect(fake.calls.length).toBe(2);
  expect((await failure(session.send({ to: ["nope"], subject: "hi", text: "there" }))).kind).toBe("bad_address");
  expect(fake.calls.length).toBe(2);
  expect(store.begun).toHaveLength(2);
  await session.close();
});

test("status codes map to kinds without leaking the token or the body text", async () => {
  const seen: MailError[] = [];
  const throttled = fakeGraph(() => reply(429, { error: { message: `${BODY_TEXT} slow down` } }));
  const throttledSession = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: throttled.fetch });
  seen.push(await failure(throttledSession.search({})));
  expect(seen[0]!.kind).toBe("timed_out");

  const forbidden = fakeGraph(() => reply(403, { error: { message: BODY_TEXT } }));
  const forbiddenSession = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: forbidden.fetch });
  expect((await failure(forbiddenSession.search({}))).kind).toBe("not_connected");

  const rejected = fakeGraph(() => reply(401, { error: { message: BODY_TEXT } }));
  const rejectedStore = intentStore();
  const rejectedSession = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: rejected.fetch, intents: rejectedStore });
  const sendErr = await failure(rejectedSession.send({ to: ["marlow@example.com"], subject: "hi", text: "there" }));
  seen.push(sendErr);
  expect(sendErr.kind).toBe("not_connected");
  expect(rejectedStore.settled[0]!.outcome).toBe("failed");

  const sendThrottle = fakeGraph(() => reply(429, { error: { message: BODY_TEXT } }));
  const sendThrottleStore = intentStore();
  const sendThrottleSession = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: sendThrottle.fetch, intents: sendThrottleStore });
  const sendThrottleErr = await failure(sendThrottleSession.send({ to: ["marlow@example.com"], subject: "hi", text: "there" }));
  seen.push(sendThrottleErr);
  expect(sendThrottleErr.kind).toBe("timed_out");
  expect(sendThrottleStore.settled[0]!.outcome).toBe("failed");

  const dropped = fakeGraph(() => { throw new TypeError("fetch failed"); });
  const droppedSession = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: dropped.fetch });
  const droppedErr = await failure(droppedSession.search({}));
  seen.push(droppedErr);
  expect(droppedErr.kind).toBe("timed_out");

  const sendDropped = fakeGraph(() => { throw new TypeError("fetch failed"); });
  const sendDroppedStore = intentStore();
  const sendDroppedSession = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: sendDropped.fetch, intents: sendDroppedStore });
  const sendDroppedErr = await failure(sendDroppedSession.send({ to: ["marlow@example.com"], subject: "hi", text: "there" }));
  seen.push(sendDroppedErr);
  expect(sendDroppedErr.kind).toBe("unknown_outcome");
  expect(sendDroppedStore.settled[0]!.outcome).toBe("unknown");

  const messages = seen.map((e) => `${e.name}: ${e.message}`).join("\n");
  expect(messages).not.toContain(TOKEN);
  expect(messages).not.toContain(BODY_TEXT);
});

test("graphScopes asks for the turned-on verbs only", () => {
  expect(graphScopes([])).toEqual(["offline_access"]);
  expect(graphScopes(["mail_read"])).toEqual(["offline_access", "Mail.Read"]);
  expect(graphScopes(["mail_send"])).toEqual(["offline_access", "Mail.Send", "Mail.ReadWrite"]);
  expect(graphScopes(["calendar_read", "calendar_write"])).toEqual(["offline_access"]);
  expect(graphScopes(["mail_read", "mail_send"])).toEqual(["offline_access", "Mail.Read", "Mail.Send", "Mail.ReadWrite"]);
  expect(microsoftTokenSource({ id: "p1" }, "acct-1", "mail_read")).toBeTypeOf("function");
});

test("a failing token source costs no request and says not connected", async () => {
  const fake = fakeGraph(() => reply(200, { value: [] }));
  const session: GraphMailSession = await openGraphMailSession(CREDS, { tokenSource: async () => { throw new OAuthError("expired"); }, fetch: fake.fetch });
  const err = await failure(session.search({}));
  expect(err).toBeInstanceOf(MailError);
  expect(err.kind).toBe("not_connected");
  expect(err.message).toBe("not_connected");
  expect(fake.calls).toHaveLength(0);
  await session.close();
});

test("a closed session refuses further work", async () => {
  const fake = fakeGraph(() => reply(200, { value: [] }));
  const session = await openGraphMailSession(CREDS, { tokenSource: async () => TOKEN, fetch: fake.fetch });
  await session.search({});
  await session.close();
  expect((await failure(session.search({}))).kind).toBe("not_connected");
  expect(fake.calls).toHaveLength(1);
});
