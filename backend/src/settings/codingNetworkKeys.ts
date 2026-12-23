// CODE-03: the sites the coding helper may reach. Empty (the default) means no network at all. Exact host names, at most 20; Home checks them on write.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const CODING_NETWORK_SETTINGS_KEYS = [SettingsKey.parse({
  key: "coding.network_allowlist", scope: "household", selector: "text", default: "", label: "Sites the coding helper may reach",
  help: "Name the web sites the coding helper may reach, like pypi.org or registry.npmjs.org, one per line or separated by commas. Exact names only: no wildcards, no network addresses, at most 20. Empty means the coding helper has no network at all. Children and teens never get this list. The engine must support it before it takes effect; the line below says whether it does.",
  level: "basic", lives_in: "household.coding", honoured_by: ["home"],
})];
