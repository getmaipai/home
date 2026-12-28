// The sentence appended to a confirmation when the store read back after a write does not match what was asked. Defined
// once here so every writer words a missed write the same way.
/** A write that left no trace in the store. */
export const NOT_SAVED = " I could not confirm it was saved.";
/** A list write that did not take: the item or the list itself is still there. */
export const STILL_ON_LIST = " It is still showing on the list.";
/** A reminder write that did not take. */
export const STILL_IN_REMINDERS = " It is still showing in your reminders.";
/** An alarm write that did not take. */
export const STILL_IN_ALARMS = " It is still showing in your alarms.";