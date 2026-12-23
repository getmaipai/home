/** The page to return to after signing in, read from router state. */
export function pathAfterSignIn(state: unknown): string {
  const from = (state as { from?: unknown } | undefined)?.from;
  if (typeof from !== "string") return "/";
  if (!from.startsWith("/")) return "/";
  if (from.startsWith("//") || from.includes("\\")) return "/";
  if (from === "/sign-in" || from.startsWith("/sign-in?")) return "/";
  return from;
}
