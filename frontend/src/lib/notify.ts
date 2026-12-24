import { i18n } from "@lingui/core";
import { toast } from "sonner";

/** CHAT-13: the one way Home shows a short notice (a toast). Four variants (success, info, warning, problem), one look: every variant passes
 * straight to the same toaster, so placement and how long it stays come from that toaster and never differ
 * by variant. A problem says what went wrong and what to do next in plain words; it never prints an error
 * object or a raw message. Call this, never `toast.*` from sonner (the notify lint in src/dev counts them). */
export type NotifyOptions = {
  /** Same id replaces the earlier notice instead of stacking a second one. */
  id?: string | number;
  description?: string;
  /** Milliseconds; leave out for the toaster's own length. */
  duration?: number;
  dismissible?: boolean;
  /** Where this one notice sits; leave out for the toaster's own place (bottom). */
  position?: "top-center";
  action?: { label: string; onClick: () => void };
  cancel?: { label: string; onClick: () => void };
};

const fallbackProblem = () => i18n._({ id: "That did not work. Try again.", message: "That did not work. Try again." });

/** A problem line must be a sentence the person can read. Anything else (an Error, an empty string) becomes the plain fallback. */
const sentence = (line: unknown): string => (typeof line === "string" && line.trim() ? line : fallbackProblem());

/** Pass the options on only when there are some, so the toaster sees exactly what the caller wrote. */
const rest = (options?: NotifyOptions): [NotifyOptions] | [] => (options ? [options] : []);

export const notify = {
  /** Something the person asked for is done. */
  success: (line: string, options?: NotifyOptions) => toast.success(line, ...rest(options)),
  /** Something worth knowing that is neither done nor wrong. */
  info: (line: string, options?: NotifyOptions) => toast.message(line, ...rest(options)),
  /** Needs a look but nothing failed outright (a refused step the person can retry elsewhere). */
  warning: (line: string, options?: NotifyOptions) => toast.warning(sentence(line), ...rest(options)),
  /** Something went wrong: say what, then what to do. */
  problem: (line: string, options?: NotifyOptions) => toast.error(sentence(line), ...rest(options)),
  /** Takes a notice back by its id (for example once the thing it warned about is gone). */
  dismiss: (id: string | number) => toast.dismiss(id),
};
