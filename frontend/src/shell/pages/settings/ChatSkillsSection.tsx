import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/dashboard/components/ui/badge";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@maipai/ui/src/dashboard/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { getIcon } from "@maipai/ui/src/icons";
import { api, type Roster, type SkillRow } from "@/lib/api";
import { RuntimeSkillsSection } from "@/shell/pages/settings/RuntimeSkills";

// SKILLS-PAGE-01 (owner, 2026-10-06): the Skills section of Chat settings.
// A skill is an installed package the assistant can use in chat: a plugin
// (a tool the model can call), a skill (plain instructions) or a project
// type. Every state here is read from the hub (GET /api/plugins/skills):
// `used_in_chat` is the same offered set this person's written chat turn
// builds. Nothing switches a skill on or off yet: nothing in the turn reads
// such a switch (THIN-2F builds it).
//
// A plain data component with no layout of its own (no page title, frame or
// width), so the per-app settings shell (APP-SETTINGS-DESIGN) places it.
// A child has no Skills section: the caller does not render it for a child,
// and it renders nothing for one either.

const SkillIcon = getIcon("puzzle");
const AddedIcon = getIcon("package");

/** In chat first, then by name. */
function bySkillOrder(a: SkillRow, b: SkillRow): number {
  return Number(b.used_in_chat) - Number(a.used_in_chat) || a.name.localeCompare(b.name);
}

function safeOfferLabel(label: string | null): string | null {
  if (!label) return null;
  if (/^[a-z][A-Za-z0-9]*$/.test(label) || /^not offered:/i.test(label) || /\b(?:developer|internal|implementation)\b/i.test(label)) return null;
  return label;
}

/** One skill's row: its name, what it does, and whether chat uses it. */
function skillRow(skill: SkillRow, minor: boolean) {
  const offerLabel = safeOfferLabel(skill.offer_label);
  const fallback = skill.offer_label && !offerLabel
    ? (/not measured/i.test(skill.offer_label) ? i18n._({ id: "Not in chat yet", message: "Not in chat yet" }) : i18n._({ id: "Off for you", message: "Off for you" }))
    : null;
  return (
    <Item key={skill.id} size="sm" data-skill-id={skill.id}>
      <ItemMedia variant="icon">
        <SkillIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{skill.name}</ItemTitle>
        <ItemDescription>{skill.description}</ItemDescription>
      </ItemContent>
      <ItemActions>
        {offerLabel || fallback ? (
          <Badge variant="outline">{offerLabel ?? fallback}</Badge>
        ) : skill.used_in_chat ? (
          <Badge variant="secondary">{i18n._({ id: "Used in chat", message: "Used in chat" })}</Badge>
        ) : (
          <Badge variant="outline">{minor ? i18n._({ id: "Not used in your chats", message: "Not used in your chats" }) : i18n._({ id: "Not used in chat yet", message: "Not used in chat yet" })}</Badge>
        )}
      </ItemActions>
    </Item>
  );
}

export function ChatSkillsSection({ person }: { person: Roster }) {
  const isChild = person.role === "child";
  const minor = isChild || person.role === "teen";
  const skillsQuery = useQuery({ queryKey: ["skills"], queryFn: () => api.skills(), enabled: !isChild });
  if (isChild) return null;
  if (skillsQuery.isLoading || skillsQuery.isError) return <AsyncState data={skillsQuery.data} error={skillsQuery.isError} isFetching={skillsQuery.isFetching} onRetry={() => void skillsQuery.refetch()} errorMessage={i18n._({ id: "Could not load skills.", message: "Could not load skills." })} loadingLabel={i18n._({ id: "Loading skills", message: "Loading skills" })}>{() => null}</AsyncState>;

  const skills = skillsQuery.data ?? [];
  const included = skills.filter((skill) => skill.origin === "bundled").sort(bySkillOrder);
  const added = skills.filter((skill) => skill.origin === "store").sort(bySkillOrder);
  return (
    <>
      <h3 className="text-sm font-medium">{i18n._({ id: "Included", message: "Included" })}</h3>
      <ItemGroup aria-label={i18n._({ id: "Included skills", message: "Included skills" })}>{included.map((skill) => skillRow(skill, minor))}</ItemGroup>
      <h3 className="text-sm font-medium">{i18n._({ id: "Added to this home", message: "Added to this home" })}</h3>
      {added.length > 0 ? (
        <ItemGroup aria-label={i18n._({ id: "Skills added to this home", message: "Skills added to this home" })}>{added.map((skill) => skillRow(skill, minor))}</ItemGroup>
      ) : (
        <Empty data-skills="added-empty">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <AddedIcon />
            </EmptyMedia>
            <EmptyTitle>{i18n._({ id: "No skills added yet", message: "No skills added yet" })}</EmptyTitle>
            <EmptyDescription>
              {i18n._({ id: "Skills added from the MaiPai Catalog will show up here.", message: "Skills added from the MaiPai Catalog will show up here." })}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {/* HOME-10: skills a person writes here (adults only; renders nothing for anyone else). */}
      <RuntimeSkillsSection person={person} />
    </>
  );
}
