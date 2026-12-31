// getmaipai/home#1544: where the Stack keeps the coding installs, read from the same engine-folder layout as ffmpeg and fpcalc (lib/fpcalcPath.ts).
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stackDataDir } from "@/lib/localStackService";

/** The newest adapter version the Stack finished installing: the highest numbered folder under `engines/coding-adapters` that holds `.adapters-ready`. Null when there is none. */
export function stackAdaptersRoot(): string | null {
  const root = join(stackDataDir(), "engines", "coding-adapters");
  try {
    let best: string | null = null; let bestOrder = -Infinity;
    for (const tag of readdirSync(root)) {
      if (!existsSync(join(root, tag, ".adapters-ready"))) continue;
      const order = Number(tag);
      // A folder whose name is not a number is not one of the Stack's versions and never wins.
      if (order > bestOrder) { best = join(root, tag); bestOrder = order; }
    }
    return best;
  } catch { /* no Stack engine folder */ }
  return null;
}

/** The secret scanner behind the Stack's `current` link, or null when the Stack did not install it. */
export function stackGitleaksPath(): string | null {
  const candidate = join(stackDataDir(), "engines", "gitleaks", "current", "gitleaks");
  return existsSync(candidate) ? candidate : null;
}