import { i18n } from "@lingui/core";
import { getIcon } from "@maipai/ui/src/icons";
import { Card } from "@maipai/ui/src/primitives/Card";
import { Avatar as SeededAvatar } from "@maipai/ui/src/primitives/Avatar";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { lookKey } from "@/shell/pages/companionFlow/CreateCharacterStep";
import { useCompanionStills } from "@/apps/chat/useCompanionAvatar";

export type EditChoiceTarget = "look" | "animate" | "personality";

/** What a person can change on a synth that already exists. Each card goes to the screen of the flow that does it. */
const CHOICES = () => ([
  { id: "look", title: i18n._({ id: "Change look", message: "Change look" }), line: i18n._({ id: "Make a new picture or use a photo.", message: "Make a new picture or use a photo." }) },
  { id: "animate", title: i18n._({ id: "Animate", message: "Animate" }), line: i18n._({ id: "Make or redo its moving and talking clips.", message: "Make or redo its moving and talking clips." }) },
  { id: "personality", title: i18n._({ id: "Personality", message: "Personality" }), line: i18n._({ id: "Change its voice, personality and history.", message: "Change its voice, personality and history." }) },
] as const satisfies ReadonlyArray<{ id: EditChoiceTarget; title: string; line: string }>);

/** The first screen of editing an existing synth: its picture and the three things worth changing. */
export function EditChoice({ companionId, name, onChoose }: { companionId: string; name: string; onChoose: (target: EditChoiceTarget) => void }) {
  // The starting picture of its look when it has one (a draft has no published avatar yet), else the picture it shows elsewhere.
  const look = useQuery({ queryKey: lookKey(companionId), queryFn: () => api.companionLook(companionId), retry: false });
  const still = useCompanionStills([companionId])[companionId];
  const Next = getIcon("arrow-right");
  const portrait = look.data?.versions.find((version) => version.id === look.data?.rest)?.url ?? still;
  return (
    <div className="flex flex-col gap-4" data-testid="edit-choice">
      <div className="flex items-center gap-4">
        {portrait ? <img src={portrait} alt={i18n._({ id: "{name}'s current picture", message: "{name}'s current picture", values: { name } })} className="size-24 rounded-lg object-cover bg-muted" /> : <SeededAvatar name={name} seed={companionId} />}
        <p className="text-row font-semibold">{name}</p>
      </div>
      <div className="flex flex-col gap-3" role="group" aria-label={i18n._({ id: "What do you want to change?", message: "What do you want to change?" })}>
        {CHOICES().map((choice) => (
          <Card key={choice.id} label={choice.title} surface="default" far={false} onSelect={() => onChoose(choice.id)}>
            <div className="flex items-center justify-between gap-4">
              <div><p className="text-row font-semibold">{choice.title}</p><p className="text-supporting text-muted-foreground">{choice.line}</p></div>
              <Next aria-hidden className="size-5 shrink-0 text-muted-foreground" />
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
