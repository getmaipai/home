// MAIL-ANALYZE-01 part D: the household switch for the weekly scam-site blocklist refresh.
// Off by default; with it off Home fetches nothing, since the job only mirrors public files.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { BLOCKLIST_CONSENT_LINE } from "@/lib/accounts/mailBlocklists";

export const MAIL_BLOCKLIST_REFRESH_KEY = "mail.blocklist_refresh";

export const MAIL_ANALYSIS_SETTINGS_KEYS = [
  SettingsKey.parse({ key: MAIL_BLOCKLIST_REFRESH_KEY, scope: "household", selector: "boolean", default: false, label: "Refresh scam-site lists weekly", help: BLOCKLIST_CONSENT_LINE, level: "basic", lives_in: "household.integrations", honoured_by: ["home"] }),
];
