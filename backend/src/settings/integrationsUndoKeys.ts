// ACTION-UNDO-03: how long Home keeps a change-journal entry so an integration write stays undoable.
// The setting controls the record's life, never the person's mail, events or contacts: after expiry the journal row is
// purged and the undo option goes with it, while the underlying change simply stays as it is.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const INTEGRATIONS_UNDO_RETENTION_DAYS_KEY = "integrations.undo_retention_days";

// INTEGRATION-READY-03: the reply guard for people with nothing linked sits behind this household switch, off by default.
export const INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY = "integrations.reply_guard_unlinked";

export const INTEGRATIONS_UNDO_SETTINGS_KEYS = [
  SettingsKey.parse({ key: INTEGRATIONS_UNDO_RETENTION_DAYS_KEY, scope: "household", selector: "number", range: { min: 1, max: 365 }, default: 30, label: "Undo history kept (days)", help: "How long Home keeps the record that lets you undo a change it made in your mail, calendar or contacts. After that the record is deleted, never your mail, events or contacts.", level: "basic", lives_in: "household.service_other", honoured_by: ["home"] }),
  SettingsKey.parse({ key: INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY, scope: "household", selector: "boolean", default: false, label: "Check replies when mail or calendar is not linked", help: "When on, Home double-checks every written reply from an adult who has no working mail or calendar account, so it never claims to have found email or events it did not read. It costs one extra quick check per reply, so it is off by default.", level: "advanced", lives_in: "household.service_mail", honoured_by: ["home"] }),
];
