// W3-F T2a: the rules of the terminal relay between a person's page and the Stack's sandbox terminal socket. Kept apart from the socket glue so each is tested alone.
import { guardianTerminalOn } from "@/lib/settings";
import { sameHostOrigin } from "@/lib/browserRelay";
import { codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import type { PersonRow } from "@/types";

export { guardianTerminalOn };
export const MAX_INPUT_BYTES = 65_536; // one frame from the page over this size is dropped as too_big

/** The Stack's terminal address for a session from its base address (`http` becomes `ws`), like upstreamAddress in lib/browserRelay.ts. */
export function terminalUpstream(stackBase: string, id: string): string {
  return `${stackBase.replace(/\/$/, "").replace(/^http/, "ws")}/stack/v1/sandboxes/${encodeURIComponent(id)}/terminal`;
}

/** Why this handshake may not open the relay, or null. Order: device token, foreign origin, Coding admission, minor without the switch, then ownership. */
export function terminalRefusal(input: { person: PersonRow; sessionId: string; origin: string | null | undefined; host: string | undefined | null; isDeviceToken: boolean; minor: boolean; terminalOn: boolean }): { status: 403 | 404; error: string } | null {
  if (input.isDeviceToken) return { status: 403, error: "A paired device cannot hold the terminal relay. Open the Code app in a browser on this household's hub instead." };
  if (!sameHostOrigin(input.origin ?? null, input.host ?? null)) return { status: 403, error: "This request did not come from the hub's own page. Open the Code app from the hub's home page and try again." };
  const coding = codingSessionRefusal(input.person);
  if (coding) return { status: 403, error: coding };
  if (input.minor && !input.terminalOn) return { status: 403, error: "The terminal is off for you. Ask a guardian to turn it on in your Settings before opening the terminal." };
  if (!getSessionRow(input.person.id, input.sessionId)) return { status: 404, error: "That session was not found. It may have been deleted." };
  return null;
}

/** The Stack's error frame as a short close reason the page has words for. Only "old_image" (the sandbox machine predates the image the terminal needs) is told apart; everything else stays "unreachable". */
export function stackErrorReason(frame: string): "old_image" | "unreachable" {
  try { return /older sandbox image/i.test(String((JSON.parse(frame) as { error?: unknown }).error ?? "")) ? "old_image" : "unreachable"; } catch { return "unreachable"; }
}

export type InputKind = "keys" | "resize" | "too_big" | "bad";

/** One frame from the page: binary is keys, text is a resize message or bad, and anything over the cap is too_big. */
export function inputKind(frame: string | Uint8Array): InputKind {
  const size = typeof frame === "string" ? new TextEncoder().encode(frame).length : frame.byteLength;
  if (size > MAX_INPUT_BYTES) return "too_big";
  if (typeof frame !== "string") return "keys";
  try {
    const parsed = JSON.parse(frame) as { resize?: { cols?: unknown; rows?: unknown } };
    if (parsed.resize && Number.isInteger(parsed.resize.cols) && Number.isInteger(parsed.resize.rows)) return "resize";
    return "bad";
  } catch { return "bad"; }
}

/** At most one terminal relay per session: a newer one replaces the older. Each relay knows its person, so a person's relays close together when asked. */
export class TerminalRelays {
  private readonly open = new Map<string, { personId: string; close: () => void }>();
  add(sessionId: string, personId: string, close: () => void): () => void {
    const first = this.open.get(sessionId);
    if (first) first.close();
    this.open.set(sessionId, { personId, close });
    return () => { if (this.open.get(sessionId)?.close === close) this.open.delete(sessionId); };
  }
  closeForSession(sessionId: string): void {
    const held = this.open.get(sessionId);
    if (held) { held.close(); this.open.delete(sessionId); }
  }
  closeForPerson(personId: string): void {
    for (const [sessionId, held] of this.open) if (held.personId === personId) { held.close(); this.open.delete(sessionId); }
  }
}