// MAIL-ANALYZE-01 part D: the blocklist refresh as a Home job behind the household setting.
// The job fetches public files only; no mailbox sweep runs here.
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { getHouseholdSettingValue } from "@/lib/settings";
import { MAIL_BLOCKLIST_REFRESH_KEY } from "@/settings/mailAnalysisKeys";
import { refreshBlocklists } from "./mailBlocklists";

/** Folder holding the offline copies of the mirrored blocklist files. */
export function blocklistDir(): string {
	return join(dataDir, "mail-blocklists");
}

interface BlocklistJobDeps {
	enabled?: () => boolean;
	refresh?: typeof refreshBlocklists;
	dir?: string;
}

/** Refresh the mirrored lists when the household turned the setting on; otherwise do nothing. */
export async function runBlocklistRefreshJob(deps: BlocklistJobDeps = {}): Promise<{ status: "off" | "ok" | "failed" }> {
	const enabled = deps.enabled ?? (() => getHouseholdSettingValue(MAIL_BLOCKLIST_REFRESH_KEY) === true);
	const refresh = deps.refresh ?? refreshBlocklists;
	const dir = deps.dir ?? blocklistDir();
	const result = await refresh({ dir, enabled: enabled() });
	return { status: result.status };
}
