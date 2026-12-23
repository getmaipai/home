import { i18n } from "@lingui/core";
import { notify } from "@/lib/notify";

/** CHAT-15: the one place a lost session is handled. Any 401 from the api client lands here; the app shell registers what
 * "signed out" means (clear the person, which sends the router to sign-in remembering the page). The notice shows once
 * per lost session however many requests fail together, and the guard re-arms when someone signs in again. */
type SignedOutHandler = () => boolean;

let handler: SignedOutHandler | null = null;
let fired = false;

/** Sign-in and session-check calls answer 401 as part of normal use, so they never count as a lost session. */
const SIGN_IN_PATHS = new Set([
  "/api/auth/me",
  "/api/auth/profiles",
  "/api/auth/setup",
  "/api/auth/select",
  "/api/auth/verify-secret",
  "/api/auth/totp/challenge",
  "/api/auth/logout",
]);

export function isSignInCall(path: string): boolean {
  return SIGN_IN_PATHS.has(path.split("?")[0] ?? path);
}

/** The shell registers its handler (returns true when it really signed someone out); pass null to remove it. */
export function setSignedOutHandler(next: SignedOutHandler | null): void {
  handler = next;
  fired = false;
}

/** Called after a successful sign-in so the next lost session shows its notice again. */
export function resetSignedOut(): void {
  fired = false;
}

export function handleSignedOut(): void {
  if (fired || !handler) return;
  if (!handler()) return;
  fired = true;
  notify.info(i18n._({ id: "You were signed out. Sign in again to continue.", message: "You were signed out. Sign in again to continue." }), { id: "signed-out" });
}
