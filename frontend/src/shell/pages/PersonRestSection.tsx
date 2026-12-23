import { SettingsRenderer } from "@/shell/pages/settings/SettingsRenderer";

/** HOME-05: a guardian's quiet time and study mode for one child or teen. Every label, hint and day name is the registry's; the hub lists these keys
 * to an owner or admin only, so a reply without them (or an empty one) draws nothing. */
export const PERSON_REST_GROUP_IDS = ["person.rest"] as const;

export function PersonRestSection({ personId, onSaved }: { personId: string; onSaved?: () => void }) {
  return (
    <div className="flex flex-col gap-3" data-testid="person-rest-section">
      <SettingsRenderer scope="person" scopeValue={`person:${personId}`} only={PERSON_REST_GROUP_IDS} titleOverrides={{ "person.rest": "Quiet time and study" }} plainRows onSaved={onSaved} />
    </div>
  );
}
