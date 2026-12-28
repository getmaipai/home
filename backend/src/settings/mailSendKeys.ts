// MAIL-SEND-ALLOWLIST-01: this person's recipient allowlist for mail send.
// Entries are whole addresses or whole domains; empty means no extra limit.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const MAIL_SEND_ALLOWLIST_KEY = "mail.send_allowlist";
export const MAIL_VIPS_KEY = "mail.vip_senders";

export const MAIL_SEND_SETTINGS_KEYS = [
  SettingsKey.parse({ key: MAIL_SEND_ALLOWLIST_KEY, scope: "person", selector: "text", default: "", label: "Who Home may email for you", help: "Addresses or whole domains (for example @school.example.org), one per line or separated by commas. When this has entries, Home refuses to send mail to anyone else, even if you say yes. Empty means no extra limit.", level: "basic", lives_in: "person.integrations", honoured_by: ["home"] }),
  SettingsKey.parse({ key: MAIL_VIPS_KEY, scope: "person", selector: "text", default: "", label: "VIP senders", help: "Senders you mark as VIP in mail. This only highlights their messages and never allows them as recipients.", level: "basic", lives_in: "person.integrations", honoured_by: ["home"] }),
];
