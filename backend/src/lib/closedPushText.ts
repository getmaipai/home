export function closedPushText(count: number): string | null {
  if (count < 1) return null;
  if (count === 1) return "Something is waiting for you.";
  return `${count} things are waiting for you.`;
}
