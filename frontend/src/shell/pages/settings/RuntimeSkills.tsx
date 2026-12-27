import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { Switch } from "@maipai/ui/src/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@maipai/ui/src/ui/toggle-group";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogSection, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Badge } from "@maipai/ui/src/dashboard/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@maipai/ui/src/dashboard/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { getIcon } from "@maipai/ui/src/icons";
import { isAdultRole } from "@/lib/audience";
import { api, isOwnerOrAdminRole, type Roster, type RuntimeSkillDetail, type RuntimeSkillLimits, type RuntimeSkillRow } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { notify } from "@/lib/notify";
import { flowErrorText } from "@/shell/pages/companionFlow/errors";
import { RuntimeSkillHistory, useUndoCorrection } from "@/shell/pages/settings/RuntimeSkillHistory";
import { RuntimeSkillTry } from "@/shell/pages/settings/RuntimeSkillTry";

// HOME-10: skills a person writes in the app (Settings > Skills > New skill). Plain instructions only: a skill never gives the assistant a tool
// and never changes a safety setting. Every save keeps a version, and Try a phrase runs a draft in a temporary chat. Adults only; an owner or
// an admin may also write one for the whole household.
const DEFAULT_LIMITS: RuntimeSkillLimits = { name_max: 60, when_max: 200, instructions_max: 4000 };
const SkillIcon = getIcon("puzzle");
const listKey = ["runtime-skills"] as const;
const mayWrite = (person: Roster) => isOwnerOrAdminRole(person.role) || isAdultRole(person.role);

type Form = { name: string; when_to_use: string; instructions: string; scope: "personal" | "household"; child_allowed: boolean };
const BLANK: Form = { name: "", when_to_use: "", instructions: "", scope: "personal", child_allowed: false };
const formOf = (skill: RuntimeSkillDetail): Form => ({ name: skill.name, when_to_use: skill.when_to_use, instructions: skill.instructions, scope: skill.scope, child_allowed: skill.child_allowed });

function SkillDialog({ skillId, person, limits, onClose }: { skillId: string | null; person: Roster; limits: RuntimeSkillLimits; onClose: () => void }) {
  const client = useQueryClient();
  const loaded = useQuery({ queryKey: [...listKey, skillId], queryFn: () => api.runtimeSkill(skillId!), enabled: skillId !== null, retry: false });
  const [form, setForm] = useState<Form>(BLANK);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => { if (loaded.data && typeof loaded.data.name === "string") setForm(formOf(loaded.data)); }, [loaded.data]);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((current) => ({ ...current, [key]: value }));
  const ready = form.name.trim() !== "" && form.when_to_use.trim() !== "" && form.instructions.trim() !== "";
  const save = useMutation({
    mutationFn: () => skillId ? api.saveRuntimeSkill(skillId, { ...form }) : api.createRuntimeSkill({ ...form }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: listKey }); notify.success(i18n._({ id: "Skill saved.", message: "Skill saved." })); onClose(); },
    onError: (e) => setError(flowErrorText(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteRuntimeSkill(skillId!),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: listKey }); notify.success(i18n._({ id: "Skill deleted.", message: "Skill deleted." })); onClose(); },
    onError: (e) => setError(flowErrorText(e)),
  });
  const admin = person.role === "owner" || person.role === "admin";
  const correction = loaded.data?.correction;
  const restored = (skill: RuntimeSkillDetail) => { if (typeof skill.name === "string") setForm(formOf(skill)); };
  const undo = useUndoCorrection(skillId, Boolean(correction), restored, setError);
  return (
    <>
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent scroll="body">
        <DialogHeader>
          <DialogTitle>{skillId ? i18n._({ id: "Edit skill", message: "Edit skill" }) : i18n._({ id: "New skill", message: "New skill" })}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription>{i18n._({ id: "A skill is a set of instructions the assistant follows when a request fits it. It cannot give the assistant new tools or change any safety setting.", message: "A skill is a set of instructions the assistant follows when a request fits it. It cannot give the assistant new tools or change any safety setting." })}</DialogDescription>
          {correction ? <DialogSection title={i18n._({ id: "Changed from a correction in chat", message: "Changed from a correction in chat" })}>
            <p className="text-body">{correction}</p>
            <div><Button variant="secondary" shape="pill" disabled={!undo.ready} onClick={undo.run}>{i18n._({ id: "Undo this change", message: "Undo this change" })}</Button></div>
          </DialogSection> : null}
          <DialogSection title={i18n._({ id: "The skill", message: "The skill" })}>
            <Input aria-label={i18n._({ id: "Name", message: "Name" })} placeholder={i18n._({ id: "Name, for example Bedtime story", message: "Name, for example Bedtime story" })} maxLength={limits.name_max} value={form.name} onChange={(event) => set("name", event.target.value)} />
            <Input aria-label={i18n._({ id: "When to use it", message: "When to use it" })} placeholder={i18n._({ id: "When to use it, in one line", message: "When to use it, in one line" })} maxLength={limits.when_max} value={form.when_to_use} onChange={(event) => set("when_to_use", event.target.value.replace(/[\r\n]+/g, " "))} />
            <Textarea aria-label={i18n._({ id: "Instructions", message: "Instructions" })} shape="rounded" rows={8} minRows={8} maxLength={limits.instructions_max} value={form.instructions} onChange={(event) => set("instructions", event.target.value)} placeholder={i18n._({ id: "What the assistant should do. For example: keep it under two minutes, use a calm voice and end with a gentle line.", message: "What the assistant should do. For example: keep it under two minutes, use a calm voice and end with a gentle line." })} />
            <p className="text-caption text-muted-foreground">{i18n._({ id: "{used} of {max}", message: "{used} of {max}", values: { used: formatNumber(form.instructions.length), max: formatNumber(limits.instructions_max) } })}</p>
          </DialogSection>
          <DialogSection title={i18n._({ id: "Who can use it", message: "Who can use it" })}>
            {skillId === null && admin ? (
              <ToggleGroup type="single" variant="segmented" fill value={form.scope} onValueChange={(value) => { if (value === "personal" || value === "household") set("scope", value); }} aria-label={i18n._({ id: "Who can use it", message: "Who can use it" })}>
                <ToggleGroupItem value="personal">{i18n._({ id: "Just me", message: "Just me" })}</ToggleGroupItem>
                <ToggleGroupItem value="household">{i18n._({ id: "Everyone at home", message: "Everyone at home" })}</ToggleGroupItem>
              </ToggleGroup>
            ) : <p className="text-body text-muted-foreground">{form.scope === "household" ? i18n._({ id: "Everyone at home can use this skill.", message: "Everyone at home can use this skill." }) : i18n._({ id: "Only you can use this skill.", message: "Only you can use this skill." })}</p>}
            <div className="flex items-center justify-between gap-3 pe-3 text-body">
              <span>{i18n._({ id: "Also allow it in children's chats", message: "Also allow it in children's chats" })}</span>
              <Switch aria-label={i18n._({ id: "Also allow it in children's chats", message: "Also allow it in children's chats" })} checked={form.child_allowed} onCheckedChange={(checked) => set("child_allowed", checked)} />
            </div>
            <p className="text-caption text-muted-foreground">{i18n._({ id: "Off by default. What the assistant answers still follows each person's age protections.", message: "Off by default. What the assistant answers still follows each person's age protections." })}</p>
          </DialogSection>
          <RuntimeSkillTry disabled={!ready} draft={() => ({ name: form.name.trim(), when_to_use: form.when_to_use.trim(), instructions: form.instructions.trim() })} />
          {skillId ? <RuntimeSkillHistory skillId={skillId} onRestored={restored} /> : null}
          {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
        </DialogBody>
        <DialogFooter>
          {skillId ? <Button variant="outline" shape="pill" disabled={remove.isPending} onClick={() => { if (confirmDelete) remove.mutate(); else setConfirmDelete(true); }}>{confirmDelete ? i18n._({ id: "Yes, delete this skill", message: "Yes, delete this skill" }) : i18n._({ id: "Delete skill", message: "Delete skill" })}</Button> : null}
          <Button variant="outline" shape="pill" disabled={save.isPending} onClick={onClose}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
          <Button shape="pill" disabled={!ready || save.isPending} onClick={() => save.mutate()}>{save.isPending ? i18n._({ id: "Saving", message: "Saving" }) : i18n._({ id: "Save skill", message: "Save skill" })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}

/** The "Skills you write" part of Settings > Skills. Renders nothing for anyone who is not an adult. */
export function RuntimeSkillsSection({ person }: { person: Roster }) {
  const allowed = mayWrite(person);
  const query = useQuery({ queryKey: listKey, queryFn: () => api.runtimeSkills(), enabled: allowed, retry: false });
  const [editing, setEditing] = useState<{ id: string | null } | null>(null);
  if (!allowed) return null;
  const skills: RuntimeSkillRow[] = Array.isArray(query.data?.skills) ? query.data.skills : [];
  const limits = query.data?.limits?.instructions_max ? query.data.limits : DEFAULT_LIMITS;
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-body font-medium">{i18n._({ id: "Skills you write", message: "Skills you write" })}</h3>
        <Button variant="secondary" shape="pill" onClick={() => setEditing({ id: null })}>{i18n._({ id: "New skill", message: "New skill" })}</Button>
      </div>
      {query.isError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={flowErrorText(query.error)} /> : null}
      {!query.isError && skills.length === 0 && !query.isLoading ? (
        <Empty data-skills="written-empty">
          <EmptyHeader>
            <EmptyMedia variant="icon"><SkillIcon /></EmptyMedia>
            <EmptyTitle>{i18n._({ id: "You have not written a skill yet", message: "You have not written a skill yet" })}</EmptyTitle>
            <EmptyDescription>{i18n._({ id: "Write instructions once, for example how you like a bedtime story told, and the assistant follows them when a request fits.", message: "Write instructions once, for example how you like a bedtime story told, and the assistant follows them when a request fits." })}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup aria-label={i18n._({ id: "Skills you write", message: "Skills you write" })}>
          {skills.map((skill) => (
            <Item key={skill.id} size="sm" data-runtime-skill-id={skill.id}>
              <ItemMedia variant="icon"><SkillIcon /></ItemMedia>
              <ItemContent>
                <ItemTitle>{skill.name}</ItemTitle>
                <ItemDescription>{skill.when_to_use}</ItemDescription>
              </ItemContent>
              <ItemActions>
                {skill.correction ? <Badge variant="secondary">{i18n._({ id: "Changed from chat", message: "Changed from chat" })}</Badge> : null}
                <Badge variant="outline">{skill.scope === "household" ? i18n._({ id: "Everyone at home", message: "Everyone at home" }) : i18n._({ id: "Just you", message: "Just you" })}</Badge>
                {skill.can_edit ? <Button variant="outline" shape="pill" aria-label={i18n._({ id: "Edit {name}", message: "Edit {name}", values: { name: skill.name } })} onClick={() => setEditing({ id: skill.id })}>{i18n._({ id: "Edit", message: "Edit" })}</Button> : null}
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      )}
      {editing ? <SkillDialog key={editing.id ?? "new"} skillId={editing.id} person={person} limits={limits} onClose={() => setEditing(null)} /> : null}
    </>
  );
}
