import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Input } from "@maipai/ui/src/ui/input";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/ui/alert-dialog";
import { api, type RuntimeSkillRow, type TurnSchedule, type TurnSchedules } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";
import { formatDate } from "@/lib/format";
import { TASK_PRESETS, presetLabel } from "./taskPresets";
import { RoutineDraftView } from "./RoutineDraftView";
import { SCHEDULE_DAYS, dayName } from "./scheduleDays";
import { GrantChecklist, NO_GRANTS, TaskGrantsList, grantsBody, type GrantPick } from "./TaskGrants";

const DAYS = SCHEDULE_DAYS;

function whenLabel(task: TurnSchedule): string {
  if (task.once_at) return formatDate(task.once_at, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const days = task.days && task.days.length > 0 ? task.days.map(dayName).join(", ") : i18n._({ id: "Every day", message: "Every day" });
  return `${days} · ${task.time ?? ""}`;
}

const NO_SKILL = "none";

/** HOME-10: the choices in a skill picker: none, each saved skill, and the task's own when the list no longer has it. */
function skillChoices(value: string, skills: RuntimeSkillRow[], loaded: boolean) {
  const gone = value !== NO_SKILL && !skills.some((skill) => skill.id === value);
  return [
    <SelectItem key={NO_SKILL} value={NO_SKILL}>{i18n._({ id: "No skill", message: "No skill" })}</SelectItem>,
    ...skills.map((skill) => <SelectItem key={skill.id} value={skill.id}>{skill.name}</SelectItem>),
    ...(gone ? [<SelectItem key={value} value={value}>{loaded ? i18n._({ id: "Skill not available", message: "Skill not available" }) : i18n._({ id: "Skill", message: "Skill" })}</SelectItem>] : []),
  ];
}

/** SCHED-02: a message a person writes for the assistant to run at a time, on its own. */
export function TaskSchedulesView({ data, onChanged, presets = false }: { data: TurnSchedules | undefined; onChanged: () => void; presets?: boolean }) {
  const [text, setText] = useState("");
  const [time, setTime] = useState("08:00");
  const [date, setDate] = useState("");
  const [days, setDays] = useState<number[]>([]);
  const [pending, setPending] = useState<TurnSchedule | null>(null);
  const [folderId, setFolderId] = useState("none");
  const [describing, setDescribing] = useState(false);
  const [grantPick, setGrantPick] = useState<GrantPick>(NO_GRANTS);
  const folders = useQuery({ queryKey: ["chat-folders", "mine"], queryFn: () => api.chatFolders(undefined, { scope: "mine" }), retry: false });
  const projects = Array.isArray(folders.data) ? folders.data : [];
  const saved = useQuery({ queryKey: ["runtime-skills"], queryFn: api.runtimeSkills, retry: false });
  const skills = Array.isArray(saved.data?.skills) ? saved.data.skills : [];
  const [skillId, setSkillId] = useState(NO_SKILL);
  const create = useHubMutation({
    verb: "save the task",
    mutationFn: () => api.createTurnSchedule({ ...(date ? { text: text.trim(), once_at: new Date(`${date}T${time}`).toISOString() } : { text: text.trim(), time, days }), ...(folderId !== "none" ? { folder_id: folderId } : {}), ...(skillId !== NO_SKILL ? { skill_id: skillId } : {}), ...(grantsBody(grantPick) ? { grants: grantsBody(grantPick) } : {}) }),
    onSuccess: () => { setText(""); setDate(""); setDays([]); setFolderId("none"); setSkillId(NO_SKILL); setGrantPick(NO_GRANTS); onChanged(); },
  });
  const cancel = useHubMutation({ verb: "cancel the task", mutationFn: (id: string) => api.cancelTurnSchedule(id), onSuccess: () => { setPending(null); onChanged(); } });
  const changeSkill = useHubMutation({ verb: "change the skill", mutationFn: (change: { id: string; skill: string }) => api.setTurnScheduleSkill(change.id, change.skill === NO_SKILL ? null : change.skill), onSuccess: onChanged });
  const rows = data?.tasks ?? [];
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="border-b px-4 py-4">
      <p className="m-0 text-supporting tracking-wider text-muted-foreground">{i18n._({ id: "SMART LIST", message: "SMART LIST" })}</p>
      <h1 className="m-0 text-title">{i18n._({ id: "Tasks", message: "Tasks" })}</h1>
      <a className="text-supporting underline" href="/made">{i18n._({ id: "See what was made for you", message: "See what was made for you" })}</a>
    </header>
    {data && !data.can_run ? <p className="m-0 border-b px-4 py-3 text-muted-foreground">{i18n._({ id: "Tasks are saved but will not run yet: the model in use has not been approved to work with nobody watching.", message: "Tasks are saved but will not run yet: the model in use has not been approved to work with nobody watching." })}</p> : null}
    <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
      <Button type="button" variant="outline" size="sm" aria-expanded={describing} onClick={() => setDescribing((open) => !open)}>{i18n._({ id: "Describe a routine", message: "Describe a routine" })}</Button>
    </div>
    {describing ? <RoutineDraftView onChanged={onChanged} /> : null}
    {presets ? <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
      <span className="text-supporting text-muted-foreground">{i18n._({ id: "Start from", message: "Start from" })}</span>
      {TASK_PRESETS.map((preset) => <Button key={preset.id} type="button" variant="outline" size="sm" onClick={() => { setText(preset.text); setTime(preset.time); setDays(preset.days); setDate(""); }}>{presetLabel(preset.id)}</Button>)}
    </div> : null}
    <form className="grid gap-3 border-b p-4" onSubmit={(event) => { event.preventDefault(); if (text.trim()) void create.run(undefined); }}>
      <label className="grid gap-1">
        <span>{i18n._({ id: "What should it do?", message: "What should it do?" })}</span>
        <Textarea value={text} maxLength={500} placeholder={i18n._({ id: "Tell me what is on my calendar today.", message: "Tell me what is on my calendar today." })} onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1"><span>{i18n._({ id: "Time", message: "Time" })}</span><Input type="time" required value={time} onChange={(event) => setTime(event.target.value)} /></label>
        <label className="grid gap-1"><span>{i18n._({ id: "Only on one date", message: "Only on one date" })}</span><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
      </div>
      {date ? null : <fieldset className="m-0 flex flex-wrap gap-3 border-0 p-0">
        <legend className="mb-1">{i18n._({ id: "Days (none means every day)", message: "Days (none means every day)" })}</legend>
        {DAYS.map((day) => <label key={day} className="flex items-center gap-2"><Checkbox checked={days.includes(day)} onCheckedChange={(on) => setDays((current) => on === true ? [...current, day].sort() : current.filter((value) => value !== day))} />{dayName(day)}</label>)}
      </fieldset>}
      {projects.length > 0 ? <div className="grid gap-1">
        <span>{i18n._({ id: "Keep the result in a project", message: "Keep the result in a project" })}</span>
        <Select value={folderId} onValueChange={setFolderId}>
          <SelectTrigger aria-label={i18n._({ id: "Project for the result", message: "Project for the result" })}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{i18n._({ id: "No project", message: "No project" })}</SelectItem>
            {projects.map((project) => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div> : null}
      {skills.length > 0 ? <div className="grid gap-1">
        <span>{i18n._({ id: "Use a skill", message: "Use a skill" })}</span>
        <Select value={skillId} onValueChange={setSkillId}>
          <SelectTrigger aria-label={i18n._({ id: "Skill for this task", message: "Skill for this task" })}><SelectValue /></SelectTrigger>
          <SelectContent>{skillChoices(skillId, skills, saved.isSuccess)}</SelectContent>
        </Select>
      </div> : null}
      <GrantChecklist pick={grantPick} onChange={setGrantPick} />
      <div><Button type="submit" disabled={create.busy || !text.trim()}>{i18n._({ id: "Save task", message: "Save task" })}</Button></div>
    </form>
    <ul className="m-0 list-none p-4">
      {data && rows.length === 0 ? <li className="py-3 text-muted-foreground">{i18n._({ id: "No tasks yet.", message: "No tasks yet." })}</li> : null}
      {rows.map((task) => <li key={task.id} className="flex flex-col gap-3 border-b py-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="m-0 break-words">{task.text}</p>
          <p className="m-0 text-supporting text-muted-foreground">{whenLabel(task)}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={task.state === "active" ? "secondary" : "outline"}>{task.state === "active" ? i18n._({ id: "On", message: "On" }) : task.state === "done" ? i18n._({ id: "Done", message: "Done" }) : i18n._({ id: "Stopped", message: "Stopped" })}</Badge>
          <Button variant="outline" disabled={cancel.busy} aria-label={i18n._({ id: "Delete task: {what}", message: "Delete task: {what}", values: { what: task.text } })} onClick={() => setPending(task)}>{i18n._({ id: "Delete task", message: "Delete task" })}</Button>
        </div>
        </div>
        {task.state !== "done" && (skills.length > 0 || task.skill_id) ? <div className="flex flex-wrap items-center gap-2">
          <span className="text-supporting text-muted-foreground">{i18n._({ id: "Skill", message: "Skill" })}</span>
          <Select value={task.skill_id ?? NO_SKILL} onValueChange={(skill) => void changeSkill.run({ id: task.id, skill })}>
            <SelectTrigger aria-label={i18n._({ id: "Skill for task: {what}", message: "Skill for task: {what}", values: { what: task.text } })}><SelectValue /></SelectTrigger>
            <SelectContent>{skillChoices(task.skill_id ?? NO_SKILL, skills, saved.isSuccess)}</SelectContent>
          </Select>
        </div> : null}
        {task.state === "active" ? <TaskGrantsList taskId={task.id} /> : null}
      </li>)}
    </ul>
    <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open) setPending(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{i18n._({ id: "Delete this task?", message: "Delete this task?" })}</AlertDialogTitle>
          <AlertDialogDescription>{pending?.text ?? ""}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{i18n._({ id: "Keep it", message: "Keep it" })}</AlertDialogCancel>
          <Button type="button" variant="destructive" disabled={cancel.busy} onClick={() => pending && void cancel.run(pending.id)}>{i18n._({ id: "Delete task", message: "Delete task" })}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}
