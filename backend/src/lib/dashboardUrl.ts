/** A robot's own server dashboard address (the page that shows its health and controls). Home only ever links to a value this accepts. */
export const DASHBOARD_URL_MAX = 200;

/** Returns the cleaned address, or null when it is not a plain http or https address of at most 200 characters (no javascript:, file:, data:, no sign-in part). */
export function parseDashboardUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (text.length === 0 || text.length > DASHBOARD_URL_MAX) return null;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.hostname === "") return null;
  const clean = url.toString();
  return clean.length <= DASHBOARD_URL_MAX ? clean : null;
}
