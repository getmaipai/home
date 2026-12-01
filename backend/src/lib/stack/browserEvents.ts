import { z } from "zod";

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

// Home-created browser tasks can register their owner here. Browser sessions
// currently started from the hosted Browser page have no person task owner.
const sessionPeople = new Map<string, string>();
export function rememberBrowserSessionPerson(sessionId: string, personId: string): void { sessionPeople.set(sessionId, personId); }
export function browserSessionPerson(sessionId: string): string | undefined { return sessionPeople.get(sessionId); }
export function forgetBrowserSessionPerson(sessionId: string): void { sessionPeople.delete(sessionId); }
