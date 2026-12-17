// Clips Home itself asked a robot for, to hear what a screen is saying (PERCEPT-23/24). The robot's one way to send sound
// is the song listen command, so its identify route hands such a clip here instead of naming a song. Memory only.
import { randomBytes } from "node:crypto";
import { issueDeviceCommand } from "@/lib/deviceCommands";

export type DialogueClip = { bytes: Uint8Array; pcmRate: number | null };
type Waiter = { deviceId: string; timer: ReturnType<typeof setTimeout>; resolve: (clip: DialogueClip | null) => void };
const waiters = new Map<string, Waiter>();
const CLIP_SECONDS = 8;
const WAIT_MS = 22_000;

type ClipLink = (message: { type: "command"; name: "send_clip"; request_id: string; seconds: number }) => void;
const links = new Map<string, ClipLink>();

/** A robot in a voice conversation hears commands on that connection, not on the device event stream. Returns the unlink. */
export function registerClipLink(deviceId: string, send: ClipLink): () => void {
  links.set(deviceId, send);
  return () => { if (links.get(deviceId) === send) links.delete(deviceId); };
}

export function requestDialogueClip(deviceId: string, issue: typeof issueDeviceCommand = issueDeviceCommand, waitMs = WAIT_MS): Promise<DialogueClip | null> {
  const requestId = randomBytes(6).toString("hex");
  return new Promise((resolve) => {
    const timer = setTimeout(() => { waiters.delete(requestId); resolve(null); }, waitMs);
    waiters.set(requestId, { deviceId, timer, resolve });
    try {
      const link = links.get(deviceId);
      if (link) link({ type: "command", name: "send_clip", request_id: requestId, seconds: CLIP_SECONDS });
      else issue(deviceId, "listen_song", { request_id: requestId, seconds: CLIP_SECONDS }, 60_000);
    } catch {
      clearTimeout(timer);
      waiters.delete(requestId);
      resolve(null);
    }
  });
}

/** True when this clip was asked for here; it then goes to the asker and nowhere else. */
export function takeDialogueClip(deviceId: string, requestId: string, clip: DialogueClip): boolean {
  const waiter = waiters.get(requestId);
  if (!waiter || waiter.deviceId !== deviceId) return false;
  clearTimeout(waiter.timer);
  waiters.delete(requestId);
  waiter.resolve(clip);
  return true;
}
