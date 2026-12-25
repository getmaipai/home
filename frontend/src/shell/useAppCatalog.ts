import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type AppRow } from "@/lib/api";
import { mergeAppCatalog, type AppEntry } from "@/shell/appCatalog";
import { useIncognitoContext } from "@/shell/incognitoContext";
import { localizeCore } from "@/shell/coreLabels";
import { CODE_PACKAGE, codeRowHidden, useCodeRedirectSetting } from "@/shell/codeRedirect";

/** The package apps this person may open (`GET /api/apps`), one query shared by the search, the favorites and every
 * app page. Install, uninstall, update and role changes invalidate `["apps"]`; it also refetches on window focus. A
 * failed or pending read is an empty list, never an error: the core apps are always there. */
export function useAppRows(): AppRow[] | undefined {
  const data = useAppsQuery().data;
  const rows = Array.isArray(data) ? data : undefined;
  // Rule 12 step 11: Code leaves every nav surface while `coding.legacy_redirect` is redirect or moved_page (CODE-09: it stays for filtered_view and off). Read only when the hub lists Code (a child or teen never does).
  const hasCode = rows?.some((row) => row.package === CODE_PACKAGE) ?? false;
  const redirect = useCodeRedirectSetting(hasCode);
  return useMemo(() => (rows && hasCode ? rows.filter((row) => !codeRowHidden(redirect.railHidden, row.package)) : rows), [rows, hasCode, redirect.railHidden]);
}

/** The same shared `["apps"]` query with its state, for a page that must tell "still loading" from "not an app". */
export function useAppsQuery() {
  return useQuery({ queryKey: ["apps"], queryFn: api.apps, retry: false, refetchOnWindowFocus: true });
}

/** The core apps merged with the package apps (`mergeAppCatalog`). */
export function useAppCatalog(): AppEntry[] {
  const { on: incognito } = useIncognitoContext();
  const rows = useAppRows();
  return mergeAppCatalog(rows, incognito).map(localizeCore);
}
