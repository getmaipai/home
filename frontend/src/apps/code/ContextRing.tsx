// CODE-COMPOSER: the context ring: a small circle that fills as the context window fills, calm, then warning, then critical, with "x of y tokens used" as its tooltip.
// CODE-09 usage ring: the same ring also draws the person's storage cap in use (`storage`), one more row of the one component. Over the cap it is full and says so.
import { i18n } from "@lingui/core";
import { ProgressRing } from "@maipai/ui/src/ui/progress-ring";
import type { CodeContext, CodeStorage } from "./codeApi";
import { byteWords, contextFraction, contextInk, contextTone, tokenWords } from "./codeTranscript";

function Row({ slot, fraction, words, text, over = false, name }: { slot: string; fraction: number | null; words: string; text: string; over?: boolean; name?: string }) {
  const strong = over || contextTone(fraction) === "primary";
  const ring = <span data-slot={slot} title={words} className="inline-flex items-center gap-1 text-body text-muted-foreground">
    <ProgressRing value={fraction ?? 0} size={18} strokeWidth={3} label={words} animated={false} tone={strong ? "primary" : "muted"} />
    <span className="tabular-nums" {...(strong ? { style: { color: over ? "var(--tint-problem-border)" : contextInk(fraction) } } : {})}>{text}</span>
  </span>;
  // The name sits above its ring, so a narrow menu never clips the figure.
  return name ? <span className="inline-flex flex-col items-start"><span className="text-supporting text-muted-foreground">{name}</span>{ring}</span> : ring;
}

/** `labelled` writes each row's name beside its figure, for a place (the mode menu) that has no heading above the ring. */
export function ContextRing({ context, storage, labelled = false }: { context?: CodeContext | undefined; storage?: CodeStorage | undefined; labelled?: boolean }) {
  if (!context && !storage) return null;
  const rows: React.ReactNode[] = [];
  if (context) {
    const fraction = contextFraction(context.used_tokens, context.window_tokens);
    const words = context.window_tokens
      ? i18n._({ id: "{used} of {window} tokens used", message: "{used} of {window} tokens used", values: { used: tokenWords(context.used_tokens), window: tokenWords(context.window_tokens) } })
      : i18n._({ id: "{used} tokens used", message: "{used} tokens used", values: { used: tokenWords(context.used_tokens) } });
    // A little used is not nothing: under half a percent reads "<1%".
    const percent = fraction === null ? null : context.used_tokens > 0 && fraction < 0.005 ? "<1%" : `${Math.round(fraction * 100)}%`;
    rows.push(<Row key="context" slot="code-context" fraction={fraction} words={words} text={percent ?? tokenWords(context.used_tokens)} {...(labelled && storage ? { name: i18n._({ id: "Context", message: "Context" }) } : {})} />);
  }
  if (storage && storage.cap_bytes > 0) {
    const raw = storage.held_bytes / storage.cap_bytes;
    const over = storage.held_bytes > storage.cap_bytes;
    const words = i18n._({ id: "{used} of {cap} storage used", message: "{used} of {cap} storage used", values: { used: byteWords(storage.held_bytes), cap: byteWords(storage.cap_bytes) } });
    const text = over ? i18n._({ id: "Over the cap", message: "Over the cap" }) : storage.held_bytes > 0 && raw < 0.005 ? "<1%" : `${Math.round(raw * 100)}%`;
    rows.push(<Row key="storage" slot="code-storage" fraction={Math.min(1, raw)} words={words} text={text} over={over} {...(labelled && context ? { name: i18n._({ id: "Storage", message: "Storage" }) } : {})} />);
  }
  return rows.length === 1 ? <>{rows[0]}</> : <span className={labelled ? "inline-flex flex-wrap items-start gap-x-3 gap-y-1" : "inline-flex flex-wrap items-center gap-x-3 gap-y-1"}>{rows}</span>;
}
