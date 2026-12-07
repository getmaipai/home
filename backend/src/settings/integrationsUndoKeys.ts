// ACTION-UNDO-03: how long Home keeps a change-journal entry so an integration write stays undoable.
// The setting controls the record's life, never the person's mail, events or contacts: after expiry the journal row is
// purged and the undo option goes with it, while the underlying change simply stays as it is.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const INTEGRATIONS_UNDO_RETENTION_DAYS_KEY = "integrations.undo_retention_days";

export const INTEGRATIONS_UNDO_SETTINGS_KEYS = [
  SettingsKey.parse({ key: INTEGRATIONS_UNDO_RETENTION_DAYS_KEY, scope: "household", selector: "number", range: { min: 1, max: 365 }, default: 30, label: "Undo history kept (days)", help: "How long Home keeps the record that lets you undo a change it made in your mail, calendar or contacts. After that the record is deleted, never your mail, events or contacts.", level: "basic", lives_in: "household.integrations", honoured_by: ["home"] }),
];
