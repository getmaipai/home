// W3-C: a reply to your own mail is recognized. The trigger deps gain an optional sentIds source; a message that
// passes the auth check and whose In-Reply-To is one of the sent ids starts exactly one brief, whether or not the
// sender filter also matched. Lists, automated replies, unknown ids and failed auth start nothing. Logs hold counts only.
import { expect, test } from "bun:test";
import { isReplyToSent, parseReplyHeaders, type ReplyHeaders } from "./mailHeaders";
import { pollMailTrigger, type TriggerDeps, type TriggerFilter } from "./mailTrigger";

const ID = "mx.example.net";
const SENT_ID = "<sent-42@mail.example.com>";
const NOW = new Date("2026-12-07T12:00:00Z");
const filter = (over: Partial<TriggerFilter> = {}): TriggerFilter => ({
	id: "flt_1", person: { id: "per_a", role: "adult", band: "adult" }, senders: ["sage@news.example.com"], enabled: true, ...over,
});

/** A raw header block with the fields the reply check reads. */
function raw(over: { from?: string; irt?: string; listId?: string; autoSubmitted?: string; auth?: string } = {}) {
	const lines = [
		`Authentication-Results: ${ID}; dmarc=pass header.from=${(over.from ?? "marlow@example.com").split("@")[1]}`,
		`From: <${over.from ?? "marlow@example.com"}>`,
		"Subject: re: hello",
	];
	if (over.irt !== undefined) lines.push(`In-Reply-To: ${over.irt}`);
	if (over.listId !== undefined) lines.push(`List-Id: ${over.listId}`);
	if (over.autoSubmitted !== undefined) lines.push(`Auto-Submitted: ${over.autoSubmitted}`);
	return `${lines.join("\r\n")}\r\n\r\n`;
}

function deps(messages: Array<{ uid: number; raw: string }>, over: Partial<TriggerDeps> = {}) {
	const started: string[] = [];
	const logs: unknown[] = [];
	const d: TriggerDeps = {
		authservId: () => ID,
		peekHeaders: async () => messages,
		startBrief: async (_person, ref) => { started.push(ref); return { status: "ran" }; },
		getCursor: () => 0,
		setCursor: () => {},
		recentRuns: () => 0,
		recordRun: () => {},
		log: (entry) => { logs.push(entry); },
		now: () => NOW,
		...over,
	};
	return { d, started, logs };
}

test("isReplyToSent: exact rules on the raw header values", () => {
	const sent = new Set([SENT_ID]);
	expect(isReplyToSent({ inReplyTo: SENT_ID }, sent)).toBe(true);
	// trimming happens, angle brackets stay part of the string
	expect(isReplyToSent({ inReplyTo: `  ${SENT_ID} ` }, sent)).toBe(true);
	expect(isReplyToSent({ inReplyTo: "<other@mail.example.com>" }, sent)).toBe(false);
	expect(isReplyToSent({}, sent)).toBe(false);
	// a non-empty List-Id always wins
	expect(isReplyToSent({ inReplyTo: SENT_ID, listId: "list.example.com" }, sent)).toBe(false);
	expect(isReplyToSent({ inReplyTo: SENT_ID, listId: "   " }, sent)).toBe(true);
	// Auto-Submitted present and not "no" (case-insensitive, trimmed) means automated
	expect(isReplyToSent({ inReplyTo: SENT_ID, autoSubmitted: "auto-replied" }, sent)).toBe(false);
	expect(isReplyToSent({ inReplyTo: SENT_ID, autoSubmitted: "AUTO-REPLIED" }, sent)).toBe(false);
	expect(isReplyToSent({ inReplyTo: SENT_ID, autoSubmitted: "no" }, sent)).toBe(true);
	expect(isReplyToSent({ inReplyTo: SENT_ID, autoSubmitted: " No " }, sent)).toBe(true);
});

test("parseReplyHeaders keeps the fetched values exactly as written", async () => {
	const h = await parseReplyHeaders(`Message-ID: ${SENT_ID}\r\nIn-Reply-To: <prev@mail.example.com>\r\nReferences: <a@mail.example.com> <prev@mail.example.com>\r\nList-Id: list.example.com\r\nAuto-Submitted: no\r\n\r\n`);
	expect(h).toEqual({
		messageId: SENT_ID,
		inReplyTo: "<prev@mail.example.com>",
		references: "<a@mail.example.com> <prev@mail.example.com>",
		listId: "list.example.com",
		autoSubmitted: "no",
	});
	expect(await parseReplyHeaders("Subject: x\r\n\r\n")).toEqual({});
});

test("a reply to an id in Sent starts one brief, once per message", async () => {
	// the sender filter also matches here: the message still starts exactly one brief
	const t = deps([{ uid: 5, raw: raw({ from: "sage@news.example.com", irt: SENT_ID }) }], { sentIds: async () => new Set([SENT_ID]) });
	const res = await pollMailTrigger(filter(), t.d);
	expect(res).toEqual({ seen: 1, matched: 1, failedAuth: 0, capped: 0, started: 1 });
	expect(t.started).toEqual(["5"]);
});

test("a reply from another sender still starts one brief when the id is in Sent", async () => {
	const t = deps([{ uid: 5, raw: raw({ from: "nova@example.com", irt: SENT_ID }) }], { sentIds: async () => new Set([SENT_ID]) });
	const res = await pollMailTrigger(filter(), t.d);
	expect(res).toMatchObject({ seen: 1, matched: 1, started: 1 });
	expect(t.started).toEqual(["5"]);
});

test("an unknown id starts nothing", async () => {
	const t = deps([{ uid: 5, raw: raw({ irt: "<unknown@mail.example.com>" }) }], { sentIds: async () => new Set([SENT_ID]) });
	const res = await pollMailTrigger(filter(), t.d);
	expect(res).toMatchObject({ seen: 1, matched: 0, started: 0 });
	expect(t.started).toEqual([]);
});

test("a List-Id mail starts nothing even when the id is in Sent", async () => {
	const t = deps([{ uid: 5, raw: raw({ irt: SENT_ID, listId: "list.example.com" }) }], { sentIds: async () => new Set([SENT_ID]) });
	const res = await pollMailTrigger(filter(), t.d);
	expect(res).toMatchObject({ seen: 1, matched: 0, started: 0 });
	expect(t.started).toEqual([]);
});

test("Auto-Submitted: auto-replied starts nothing even when the id is in Sent", async () => {
	const t = deps([{ uid: 5, raw: raw({ irt: SENT_ID, autoSubmitted: "auto-replied" }) }], { sentIds: async () => new Set([SENT_ID]) });
	const res = await pollMailTrigger(filter(), t.d);
	expect(res).toMatchObject({ seen: 1, matched: 0, started: 0 });
	expect(t.started).toEqual([]);
});

test("a failed auth check starts nothing", async () => {
	const badRaw = raw({ irt: SENT_ID }).replace(`dmarc=pass`, `dmarc=fail`);
	const t = deps([{ uid: 5, raw: badRaw }], { sentIds: async () => new Set([SENT_ID]) });
	const res = await pollMailTrigger(filter(), t.d);
	expect(res).toMatchObject({ seen: 1, failedAuth: 1, matched: 0, started: 0 });
	expect(t.started).toEqual([]);
});

test("without the sentIds dependency the poll behaves exactly as before", async () => {
	const hit = deps([{ uid: 5, raw: raw({ from: "sage@news.example.com", irt: SENT_ID }) }]);
	expect(await pollMailTrigger(filter(), hit.d)).toEqual({ seen: 1, matched: 1, failedAuth: 0, capped: 0, started: 1 });
	expect(hit.started).toEqual(["5"]);
	const miss = deps([{ uid: 5, raw: raw({ from: "nova@example.com", irt: SENT_ID }) }]);
	expect(await pollMailTrigger(filter(), miss.d)).toMatchObject({ seen: 1, matched: 0, started: 0 });
	expect(miss.started).toEqual([]);
});

test("logs hold counts only: no address, subject or id ever appears", async () => {
	const t = deps(
		[{ uid: 5, raw: raw({ irt: SENT_ID }) }, { uid: 6, raw: raw({ from: "nova@example.com", irt: "<unknown@mail.example.com>" }) }],
		{ sentIds: async () => new Set([SENT_ID]) },
	);
	await pollMailTrigger(filter(), t.d);
	const text = JSON.stringify(t.logs);
	expect(t.logs.length).toBeGreaterThan(0);
	for (const secret of ["sage@news.example.com", "nova@example.com", "re: hello", SENT_ID, "<unknown@mail.example.com>", "per_a"]) {
		expect(text).not.toContain(secret);
	}
});
