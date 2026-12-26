// A hub refusal shown as it was sent: the hub writes each one as a plain sentence with the next step.
import { i18n } from "@lingui/core";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";

export const sentenceOf = (error: unknown): string => error instanceof Error && error.message.trim() !== ""
  ? error.message
  : i18n._({ id: "Home could not finish that. Check that the hub is running, then try again.", message: "Home could not finish that. Check that the hub is running, then try again." });

/** The kit Alert for a refusal, or nothing. A plain function (not a component) so Home wraps no kit Element. */
export const refusal = (error: unknown) => error ? <Alert variant="destructive" role="alert"><AlertDescription>{sentenceOf(error)}</AlertDescription></Alert> : null;
