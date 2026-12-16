// W3-B2 part A: how much a reply is worth to the person it answers. The mail itself never leaves this module except as
// the excerpt handed to the Stack's classifier, and nothing about it is stored or logged: only the label comes back.
import { pickTextPart, type ImapLike } from "./imap";
import { stackFetch } from "@/lib/stack/stackFetch";
import { getStackUrl } from "@/lib/stackEngine";

/** What the classifier says one reply is worth: alert now, keep for a digest, or skip entirely. */
export type Worth = "alert" | "digest" | "silent";

const WORTH_LABELS: readonly string[] = ["alert", "digest", "silent"];
const EXCERPT_MAX_BYTES = 4000;

/** The message body as one excerpt for the classifier: the subject line, then up to 4000 bytes of text. */
export async function replyExcerpt(client: ImapLike, uid: number, subject: string): Promise<string> {
	const msg = await client.fetchOne("INBOX", uid, ["BODYSTRUCTURE"], { uid: true });
	const part = pickTextPart(msg.bodyStructure);
	if (!part) throw new Error("the reply carries no readable text part");
	const downloaded = await client.download("INBOX", uid, part.part, { maxBytes: EXCERPT_MAX_BYTES });
	let text = Buffer.from(downloaded.content).toString("utf8");
	if (part.type === "text" && part.subtype === "html") text = text.replace(/<[^>]*>/g, "");
	return `Subject: ${subject}\n\n${text}`;
}

/** One reply through the home's own model: "silent", "digest" or "alert". Any failure reads as "digest", the safe middle. */
type FetchLike = (input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>;

export async function replyWorth(text: string, call: FetchLike = stackFetch): Promise<Worth> {
	try {
		const base = getStackUrl();
		if (base === null) return "digest";
		const res = await call(`${base.replace(/\/$/, "")}/v1/classify`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ set: "mail_worth", text }),
			signal: AbortSignal.timeout(20_000),
		});
		if (res.status !== 200) return "digest";
		const body = await res.json() as { label?: unknown };
		const label = typeof body.label === "string" ? body.label : "";
		return WORTH_LABELS.includes(label) ? (label as Worth) : "digest";
	} catch {
		return "digest";
	}
}