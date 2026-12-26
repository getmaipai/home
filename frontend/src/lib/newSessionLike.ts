// Phase 3 port P3: "New session like this one" stays in chat. A card or shortcut that wants a new session modeled on an existing one asks the chat page to open
// its new-session dialog with the same folder, mode and place. The values are the ones the old screen read from `?like=`, `?folder=`, `?mode=` and `?env=`.
import type { CodeSession } from "@/apps/code/codeApi";

export const NEW_SESSION_LIKE_EVENT = "maipai:new-session-like";

export interface NewSessionLike {
  /** The session the new one is modeled on. */
  sessionId: string;
  mode?: CodeSession["mode"];
  /** A folder under the hub's projects, as the folder chip shows it. */
  folder?: string;
  /** The place (environment) the new session runs in. */
  environment?: string;
}

export const openNewSessionLike = (like: NewSessionLike): void => { window.dispatchEvent(new CustomEvent<NewSessionLike>(NEW_SESSION_LIKE_EVENT, { detail: like })); };
