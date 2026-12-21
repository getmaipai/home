export function approvalHistory(
  rows: readonly { tool: string; decision: string }[],
  tool: string,
): { accepted: boolean; edited: boolean }[] {
  const history: { accepted: boolean; edited: boolean }[] = [];
  for (const row of rows) {
    if (row.tool !== tool) continue;
    switch (row.decision) {
      case "answered_yes":
        history.push({ accepted: true, edited: false });
        break;
      case "answered_no":
        history.push({ accepted: false, edited: false });
        break;
      case "edited_yes":
        history.push({ accepted: true, edited: true });
        break;
      default:
        break;
    }
  }
  return history;
}
