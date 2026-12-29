/** Canonical route patterns registered by the frontend router. */
export const FRONTEND_ROUTE_PATTERNS = [
  "/setup", "/setup/away", "/people/:id/enroll-face", "/chat", "/chat/projects", "/chat/projects/:id",
  "/files", "/media", "/media/search", "/storage/trash", "/settings", "/settings/:section?/:detailId?",
  "/apps/audio/like-this", "/apps/news/discuss", "/apps/code/*", "/projects/*", "/apps/*", "/companions", "/companions/create",
  "/companions/:id/create", "/companions/:id", "/people", "/people/:id", "/storage", "/performance", "/trace/:turnId",
  "/updates", "/repairs", "/activity", "/made", "/setup/review", "/status", "/backups", "/commands", "/privacy",
  "/users", "/reference/*", "/browser", "/wikipedia/*", "/all-apps", "/reminders", "/scheduled", "/calendar", "/money", "/trackers", "/trackers/:id", "/goals", "/clock", "/notes", "/family-calendar", "/house", "/",
] as const;
