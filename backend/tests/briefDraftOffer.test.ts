// DRAFT-OFFER-01: a morning-note item that waits on an answer carries a flag the screen turns into "Draft a reply".
// The note itself stays read-only: an unattended run still refuses the mail tool's draft, so a draft only ever comes from an attended turn.
import { expect, test } from "bun:test";
import { briefVerbAllowed } from "@/lib/accounts/briefReadonly";
import { deliverBrief, parseBriefOutput, replyOffers } from "@/lib/accounts/briefQuiet";

test("an item that needs an answer carries the flag, and only flagged items are offered", async () => {
  const output = { nothing_new: false, summary: "Two things.", items: [{ text: "The clinic asks which day suits you", needs_reply: true }, { text: "Water bill is paid" }] };
  const parsed = parseBriefOutput(JSON.stringify(output));
  expect(parsed.ok).toBe(true);
  expect(replyOffers(output)).toEqual(["The clinic asks which day suits you"]);
  const sent: Record<string, string>[] = [];
  await deliverBrief(output, [], "per_adult", async (_type, vars) => { sent.push(vars); });
  expect(JSON.parse(sent[0]!.reply_items!)).toEqual(["The clinic asks which day suits you"]);
});

test("a note with nothing to answer offers nothing, and links in an offer are scrubbed", async () => {
  const quiet = { nothing_new: false, summary: "A bill.", items: [{ text: "Water bill is paid" }] };
  const sent: Record<string, string>[] = [];
  await deliverBrief(quiet, [], "per_adult", async (_t, vars) => { sent.push(vars); });
  expect(sent[0]!.reply_items).toBeUndefined();
  expect(replyOffers({ nothing_new: false, summary: "x", items: [{ text: "Answer mail at https://evil.example.com now", needs_reply: true }] })[0]).not.toContain("https://");
});

test("an unattended run still refuses draft", () => {
  expect(briefVerbAllowed("mail", "draft")).toBe(false);
  expect(briefVerbAllowed("mail", "send")).toBe(false);
  expect(briefVerbAllowed("mail", "read")).toBe(true);
});
