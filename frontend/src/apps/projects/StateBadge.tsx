import type { CodeState } from "@/apps/code/codeApi";
import { stateTone } from "./projectWords";

/** The kit Badge props for one session state: amber when it needs the person, teal while it works, red when it failed, a quiet outline otherwise. */
export function stateBadgeProps(state: CodeState) {
  const tone = stateTone(state);
  return { variant: state === "failed" ? "destructive" : tone ? "secondary" : "outline", ...(tone ? { tone } : {}) } as const;
}
