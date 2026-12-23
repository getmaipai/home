import { i18n } from "@lingui/core";

/** I18N-B2: the "Could not ${verb}." sentence of useHubMutation, one catalog message per verb. Every `verb:` a screen passes has a row
 * here (hubMutationVerbs.test.ts walks the source); a verb with no row falls back to the English sentence, so a new call site never breaks. */
const COULD_NOT: Record<string, () => string> = {
  "archive or unarchive this session": () => i18n._({ id: "Could not archive or unarchive this session.", message: "Could not archive or unarchive this session." }),
  "bring this session back": () => i18n._({ id: "Could not bring this session back.", message: "Could not bring this session back." }),
  "delete this session": () => i18n._({ id: "Could not delete this session.", message: "Could not delete this session." }),
  "pin or unpin this session": () => i18n._({ id: "Could not pin or unpin this session.", message: "Could not pin or unpin this session." }),
  "retry this session": () => i18n._({ id: "Could not retry this session.", message: "Could not retry this session." }),
  "rename this session": () => i18n._({ id: "Could not rename this session.", message: "Could not rename this session." }),
  "draft the routine": () => i18n._({ id: "Could not draft the routine.", message: "Could not draft the routine." }),
  "save the routine": () => i18n._({ id: "Could not save the routine.", message: "Could not save the routine." }),
  "take back the permission": () => i18n._({ id: "Could not take back the permission.", message: "Could not take back the permission." }),
  "undo that": () => i18n._({ id: "Could not undo that.", message: "Could not undo that." }),
  "save the permission": () => i18n._({ id: "Could not save the permission.", message: "Could not save the permission." }),
  "cancel the task": () => i18n._({ id: "Could not cancel the task.", message: "Could not cancel the task." }),
  "download this session": () => i18n._({ id: "Could not download this session.", message: "Could not download this session." }),
  "save the task": () => i18n._({ id: "Could not save the task.", message: "Could not save the task." }),
  "cancel the schedule": () => i18n._({ id: "Could not cancel the schedule.", message: "Could not cancel the schedule." }),
  "change the timer": () => i18n._({ id: "Could not change the timer.", message: "Could not change the timer." }),
  "change this chat's companion": () => i18n._({ id: "Could not change this chat's companion.", message: "Could not change this chat's companion." }),
  "complete engine setup": () => i18n._({ id: "Could not complete engine setup.", message: "Could not complete engine setup." }),
  "save the Bark settings": () => i18n._({ id: "Could not save the Bark settings.", message: "Could not save the Bark settings." }),
  "send the Bark test": () => i18n._({ id: "Could not send the Bark test.", message: "Could not send the Bark test." }),
  "delete this job": () => i18n._({ id: "Could not delete this job.", message: "Could not delete this job." }),
  "pause or resume this job": () => i18n._({ id: "Could not pause or resume this job.", message: "Could not pause or resume this job." }),
  "delete the alarm": () => i18n._({ id: "Could not delete the alarm.", message: "Could not delete the alarm." }),
  "delete the quick timer": () => i18n._({ id: "Could not delete the quick timer.", message: "Could not delete the quick timer." }),
  "revoke the link key": () => i18n._({ id: "Could not revoke the link key.", message: "Could not revoke the link key." }),
  "save access": () => i18n._({ id: "Could not save access.", message: "Could not save access." }),
  "save how the call went": () => i18n._({ id: "Could not save how the call went.", message: "Could not save how the call went." }),
  "save the alarm": () => i18n._({ id: "Could not save the alarm.", message: "Could not save the alarm." }),
  "save the quick timer": () => i18n._({ id: "Could not save the quick timer.", message: "Could not save the quick timer." }),
  "save your appearance": () => i18n._({ id: "Could not save your appearance.", message: "Could not save your appearance." }),
  "skip the next alarm": () => i18n._({ id: "Could not skip the next alarm.", message: "Could not skip the next alarm." }),
  "test the connection": () => i18n._({ id: "Could not test the connection.", message: "Could not test the connection." }),
  "make a code": () => i18n._({ id: "Could not make a code.", message: "Could not make a code." }),
  "unlink Telegram": () => i18n._({ id: "Could not unlink Telegram.", message: "Could not unlink Telegram." }),
  "start that errand": () => i18n._({ id: "Could not start that errand.", message: "Could not start that errand." }),
  "send your choice": () => i18n._({ id: "Could not send your choice.", message: "Could not send your choice." }),
  "change that errand": () => i18n._({ id: "Could not change that errand.", message: "Could not change that errand." }),
  "answer that errand": () => i18n._({ id: "Could not answer that errand.", message: "Could not answer that errand." }),
  "delete the routine": () => i18n._({ id: "Could not delete the routine.", message: "Could not delete the routine." }),
  "watch that price": () => i18n._({ id: "Could not watch that price.", message: "Could not watch that price." }),
  "start watching": () => i18n._({ id: "Could not start watching.", message: "Could not start watching." }),
  "read that watch": () => i18n._({ id: "Could not read that watch.", message: "Could not read that watch." }),
  "save the watch": () => i18n._({ id: "Could not save the watch.", message: "Could not save the watch." }),
  "pause or resume the watch": () => i18n._({ id: "Could not pause or resume the watch.", message: "Could not pause or resume the watch." }),
  "remove the watch": () => i18n._({ id: "Could not remove the watch.", message: "Could not remove the watch." }),
  "update reminders": () => i18n._({ id: "Could not update reminders.", message: "Could not update reminders." }),
  "update the alarm": () => i18n._({ id: "Could not update the alarm.", message: "Could not update the alarm." }),
  "update the reminder": () => i18n._({ id: "Could not update the reminder.", message: "Could not update the reminder." }),
  "delete the schedule": () => i18n._({ id: "Could not delete the schedule.", message: "Could not delete the schedule." }),
  "change the schedule": () => i18n._({ id: "Could not change the schedule.", message: "Could not change the schedule." }),
  "change the price watch": () => i18n._({ id: "Could not change the price watch.", message: "Could not change the price watch." }),
  "delete the price watch": () => i18n._({ id: "Could not delete the price watch.", message: "Could not delete the price watch." }),
  "delete the reminder": () => i18n._({ id: "Could not delete the reminder.", message: "Could not delete the reminder." }),
  "run the schedule": () => i18n._({ id: "Could not run the schedule.", message: "Could not run the schedule." }),
  "check the price watch": () => i18n._({ id: "Could not check the price watch.", message: "Could not check the price watch." }),
};

export const HUB_MUTATION_VERBS: readonly string[] = Object.keys(COULD_NOT);

/** "Could not <verb>." in the person's language; English for a verb the table does not have. */
export function couldNotLine(verb: string): string {
  return COULD_NOT[verb]?.() ?? `Could not ${verb}.`;
}
