/** The only plain adds that may earn a "stop asking" offer: the tool (when named) and the action must BOTH be on these lists.
 * Everything else, including any name not known here, is a mandatory confirmation. */
const PLAIN_TOOLS = new Set(["lists", "remind", "assistant"]);
/** The bare name "add" says nothing about what it adds to, so it is plain only beside a plain tool. */
const GENERIC_ACTIONS = new Set(["add"]);
const PLAIN_ACTIONS = new Set(["add", "add_item", "add_items", "create_item", "create_list", "create_reminder", "watch_add", "create_watch"]);

/** Split "tool.action" into its parts; an explicit tool argument wins. */
function parts(action: string, tool: string): { tool: string; action: string } {
  const dot = action.lastIndexOf(".");
  if (dot < 0) return { tool: tool.toLowerCase(), action: action.toLowerCase() };
  const prefix = action.slice(0, dot).toLowerCase();
  // A dotted name that disagrees with the tool argument is a name we cannot vouch for.
  return { tool: tool && tool.toLowerCase() !== prefix ? "?mismatch" : prefix, action: action.slice(dot + 1).toLowerCase() };
}

/** Actions that always require an explicit confirmation click, and never offer or remember "stop asking".
 * Default is mandatory (STEER-09): purchases, money, messages, posts, bookings and any name we do not know. Only a plain
 * list or watch add, decided by tool and action name together, may earn the offer. Both empty means no action at all. */
export function mandatoryConfirm(action: string, tool = ""): boolean {
  const p = parts(action, tool);
  if (!p.action && !p.tool) return false;
  if (!p.action) return true;
  if (p.tool && !PLAIN_TOOLS.has(p.tool)) return true;
  if (!p.tool && GENERIC_ACTIONS.has(p.action)) return true;
  return !PLAIN_ACTIONS.has(p.action);
}
