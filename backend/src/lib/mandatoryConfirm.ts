const MANDATORY_CONFIRM_ACTIONS = new Set([
  "push",
  "pull_request",
  "delete_session",
  "host_new",
  "purchase",
  "send_money",
]);

/** Actions that always require an explicit confirmation click. */
export function mandatoryConfirm(action: string): boolean {
  return MANDATORY_CONFIRM_ACTIONS.has(action);
}