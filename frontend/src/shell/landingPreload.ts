// UI-SPEED-05: Home and Chat are their own chunks (the shell chunk was 412 KB gzipped with both inside), and the one the address lands on
// starts downloading beside the shell, not after it. A page that is not the landing page loads on first visit, like every other page.
export const loadDashboardPage = () => import("@/shell/pages/DashboardPage");
export const loadChatPage = () => import("@/shell/pages/ChatPage");

/** Which landing chunk an address needs: "home", "chat" or none. */
export function landingFor(pathname: string): "home" | "chat" | null {
  if (pathname === "/" || pathname === "") return "home";
  return /^\/chat(\/|$)/.test(pathname) ? "chat" : null;
}

/** Start the landing page's chunk now (called from main.tsx, beside the shell's own preload). */
export function preloadLanding(pathname: string): void {
  const landing = landingFor(pathname);
  if (landing === "home") void loadDashboardPage().catch(() => undefined);
  else if (landing === "chat") void loadChatPage().catch(() => undefined);
}
