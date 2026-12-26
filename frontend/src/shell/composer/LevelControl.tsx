import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { tierWord } from "@/apps/code/codeTranscript";
import type { CodeTier } from "@/apps/code/codeApi";

/** Phone only: the Level of a local-coder session as one quiet word in the meta row (a phone has no header). Lists only the levels the hub offers; a pick applies from the next message. */
export function LevelControl({ value, tiers, onChange }: { value: CodeTier; tiers: readonly CodeTier[]; onChange: (tier: CodeTier) => void }) {
  // One level only: nothing to choose, so the word stands alone as a fact.
  if (tiers.length < 2) return <span data-fact="level" className="inline-flex px-2 text-muted-foreground">{tierWord(value)}</span>;
  return (
    <span data-fact="level" className="inline-flex"><DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="xs" aria-label={i18n._({ id: "Level: {tier}", message: "Level: {tier}", values: { tier: tierWord(value) } })} className="text-muted-foreground">{tierWord(value)}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as CodeTier)}>
          {tiers.map((tier) => <DropdownMenuRadioItem key={tier} value={tier}>{tierWord(tier)}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu></span>
  );
}
