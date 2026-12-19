import { z } from "zod";
import { readFileSync, writeFileSync } from "node:fs";
import { makeDir } from "@/lib/classFolders";
import { dirname, join } from "node:path";
import { classDir } from "@/lib/paths";

export const BrowserNeedsPersonSchema = z.object({
  session: z.string().min(1), host: z.string().min(1), reason: z.string().min(1),
  key_name: z.string().nullable(), needed: z.boolean(),
});
export type BrowserNeedsPersonEvent = { type: "browser.needs_person"; data: z.infer<typeof BrowserNeedsPersonSchema> };

export function browserEventFrom(frame: { event: string; data: string }): BrowserNeedsPersonEvent | null {
  if (frame.event !== "browser.needs_person") return null;
  try {
    const envelope = JSON.parse(frame.data) as { data?: unknown };
    return { type: frame.event, data: BrowserNeedsPersonSchema.parse(envelope.data) };
  } catch { return null; }
}

// Who owns each browser session Home knows about (an agent session a person started, or one Home created for them). Kept in a small file in the
// runtime folder so a Home restart does not lock an adult out of a session that is still running. Ids only: no address, title or page text.
const OWNERS_CAP = 500;
let sessionPeople: Map<string, string> | null = null;
const ownersFile = (): string => join(classDir("runtime"), "browser-session-owners.json");
function owners(): Map<string, string> {
  if (sessionPeople) return sessionPeople;
  sessionPeople = new Map();
  try {
    const rows = JSON.parse(readFileSync(ownersFile(), "utf8")) as unknown;
    if (rows && typeof rows === "object") for (const [id, person] of Object.entries(rows)) if (typeof person === "string") sessionPeople.set(id, person);
  } catch { /* no file yet, or unreadable: start empty (fails closed for an adult) */ }
  return sessionPeople;
}
function save(): void {
  const map = owners();
  while (map.size > OWNERS_CAP) map.delete(map.keys().next().value as string);
  try { makeDir(dirname(ownersFile()), { recursive: true }); writeFileSync(ownersFile(), JSON.stringify(Object.fromEntries(map))); } catch { /* the in-memory copy still serves this run */ }
}
export function rememberBrowserSessionPerson(sessionId: string, personId: string): void { owners().set(sessionId, personId); save(); }
export function browserSessionPerson(sessionId: string): string | undefined { return owners().get(sessionId); }
export function forgetBrowserSessionPerson(sessionId: string): void { if (owners().delete(sessionId)) save(); }
/** Tests only: drop the in-memory copy so the next read loads the file again. */
export function __resetBrowserOwnersForTests(): void { sessionPeople = null; }
