// W2-B: the Code app's plain words for the companion speaker and the composer modes. One place, so the thread, the queue and the composer cannot drift.
import { i18n } from "@lingui/core";

/** The composer's opening line, naming the companion who answers. */
export const messageWords = (name: string): string =>
  i18n._({ id: "Message {name}. Type @ to point at a file.", message: "Message {name}. Type @ to point at a file.", values: { name } });

/** The status line while the session waits on the person. The "{name} asks" line is the kit question card's own. */
export const waitingWords = (): string => i18n._({ id: "Waiting for you", message: "Waiting for you" });

/** The composer's mode pill names, in plain words: what each mode does, not the engine's term. */
export function modeName(id: string): string {
  switch (id) {
    case "ask": return i18n._({ id: "Asks first", message: "Asks first" });
    case "auto_edit": return i18n._({ id: "Edits by itself", message: "Edits by itself" });
    case "full_access": return i18n._({ id: "Full access", message: "Full access" });
    case "unattended": return i18n._({ id: "Works alone", message: "Works alone" });
    case "measure_first": return i18n._({ id: "Measures first", message: "Measures first" });
    case "plan": return i18n._({ id: "Plans only", message: "Plans only" });
    default: return i18n._({ id: "Plans only", message: "Plans only" });
  }
}