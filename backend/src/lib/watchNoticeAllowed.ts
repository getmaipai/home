const DAY_MS = 24 * 3_600_000;

export function watchNoticeAllowed(input: {
  now: number;
  dailyCap: number;
  sent: readonly { watchId: string; finding: string; at: string }[];
  watchId: string;
  finding: string;
}): boolean {
  const finding = input.finding.trim();
  if (finding.length === 0) return false;

  for (const entry of input.sent) {
    if (entry.watchId === input.watchId && entry.finding === finding) return false;
  }

  let recent = 0;
  for (const entry of input.sent) {
    const atMs = Date.parse(entry.at);
    if (Number.isFinite(atMs) && input.now - atMs < DAY_MS) recent += 1;
  }
  return recent < input.dailyCap;
}
