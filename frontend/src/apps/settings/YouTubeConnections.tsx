import { useEffect, useState } from "react";
import { i18n } from "@lingui/core";
import { formatDateTime } from "@/lib/format";
import { Section } from "@maipai/ui/src/primitives/Section";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { createHomeConnectionsClient } from "@/lib/stackConnectionsClient";
import type { SettingsViewProps } from "@/shell/pages/settings/settingsViews";

type Exit = { id: string; name: string; kind: "home" | "vpn"; state: "healthy" | "resting"; resting_until: string | null; today: number; share_used: number; health: number; signal: number };
type Job = { job: string; exit: string | null; strict: boolean };
type View = { exits: Exit[]; jobs: Job[] };
type Rule = { match: { kind: "purpose"; purpose: string }; route: string; strict: boolean };
const jobLabel = (job: string) => job === "youtube.save" ? i18n._({ id: "Saving videos", message: "Saving videos" }) : job === "youtube.check" ? i18n._({ id: "Checking channels", message: "Checking channels" }) : i18n._({ id: "Watching and searching", message: "Watching and searching" });

export function YouTubeConnections({ person }: SettingsViewProps) {
  const [view, setView] = useState<View | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [error, setError] = useState("");
  const egress = createHomeConnectionsClient().egress!;
  const load = async () => {
    try {
      const [nextView, result] = await Promise.all([
        fetch("/api/connections/stack/youtube/exits").then(async (response) => { if (!response.ok) throw new Error(i18n._({ id: "Check that the engine is running, then reload this page.", message: "Check that the engine is running, then reload this page." })); const body = await response.json() as Partial<View>; if (!Array.isArray(body.exits) || !Array.isArray(body.jobs)) throw new Error(i18n._({ id: "Check that the engine is running, then reload this page.", message: "Check that the engine is running, then reload this page." })); return body as View; }),
        egress.rules() as Promise<{ rules: Rule[] }>,
      ]);
      setView(nextView); setRules((result.rules ?? []).filter((rule) => rule.match?.kind === "purpose")); setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : i18n._({ id: "Check that the engine is running, then reload this page.", message: "Check that the engine is running, then reload this page." })); }
  };
  useEffect(() => { if (person.role === "owner" || person.role === "admin") void load(); }, [person.role]);
  if (person.role !== "owner" && person.role !== "admin") return null;
  async function choose(job: string, route: string) {
    setError("");
    try {
      if (route === "automatic") await egress.deleteRule(`purpose:${job}`);
      else await egress.putRule({ match: { kind: "purpose", purpose: job }, route, strict: rules.find((candidate) => candidate.match.purpose === job)?.strict ?? false });
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : i18n._({ id: "The route was not saved. Check that the engine is running, then try again.", message: "The route was not saved. Check that the engine is running, then try again." })); }
  }
  return <Section heading={i18n._({ id: "YouTube connections", message: "YouTube connections" })}>
    {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
    {!view ? (error ? null : <p role="status">{i18n._({ id: "Loading routes…", message: "Loading routes…" })}</p>) : <>
      {view.exits.map((exit) => {
        const name = exit.id === "direct" ? i18n._({ id: "Home connection", message: "Home connection" }) : exit.name;
        const values = { name, count: exit.today };
        return <p key={exit.id}>{exit.state !== "resting" ? i18n._({ id: "{name}: healthy; today {count}", message: "{name}: healthy; today {count}", values: values })
          : i18n._({ id: "{name}: resting until {until}; today {count}", message: "{name}: resting until {until}; today {count}", values: { ...values, until: exit.resting_until ? formatDateTime(exit.resting_until, { weekday: "short", hour: "numeric", minute: "2-digit" }) : i18n._({ id: "later", message: "later" }) } })}</p>;
      })}
      {view.jobs.map((job) => {
        const rule = rules.find((candidate) => candidate.match.purpose === job.job);
        const current = job.exit === "direct" ? i18n._({ id: "the home connection", message: "the home connection" }) : job.exit ?? i18n._({ id: "nothing available", message: "nothing available" });
        return <div key={job.job}><label>{jobLabel(job.job)}<Select value={rule?.route ?? "automatic"} onValueChange={(route) => void choose(job.job, route)}><SelectTrigger aria-label={jobLabel(job.job)}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="automatic">{i18n._({ id: "Automatic", message: "Automatic" })}</SelectItem>{view.exits.filter((exit) => exit.id !== "direct").map((exit) => <SelectItem key={exit.id} value={exit.id}>{exit.name}</SelectItem>)}<SelectItem value="direct">{i18n._({ id: "Home connection", message: "Home connection" })}</SelectItem></SelectContent></Select></label><p>{i18n._({ id: "Now using {current}", message: "Now using {current}", values: { current } })}</p></div>;
      })}
    </>}
  </Section>;
}
