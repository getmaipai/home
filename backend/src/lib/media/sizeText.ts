const KB = 1024;
const MB = 1024 * 1024;

// Below 0.1 MB a file reads in whole KB so tiny files never show "0.0 MB".
export function sizeText(bytes: number): string {
  if (bytes < 0.1 * MB) return `${Math.max(1, Math.round(bytes / KB))} KB`;
  return `${(bytes / MB).toFixed(1)} MB`;
}
