export function neverAlone(step: { action: string; newRecipient?: boolean; forAnotherPerson?: boolean }): boolean {
  if (step.forAnotherPerson === true) return true;
  if (step.newRecipient === true) return true;
  const action = step.action;
  if (action === "purchase" || action === "send_money" || action === "change_password" || action === "delete") return true;
  if (action.startsWith("delete_")) return true;
  return false;
}