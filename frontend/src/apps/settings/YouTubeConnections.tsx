import { useEffect, useState } from "react";
import { Section } from "@maipai/ui/src/primitives/Section";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { createHomeConnectionsClient } from "@/lib/stackConnectionsClient";
import type { SettingsViewProps } from "@/shell/pages/settings/settingsViews";

type Exit = { id: string; name: string; kind: "home" | "vpn"; state: "healthy" | "resting"; resting_until: string | null; today: number; share_used: number; health: number; signal: number };
type Job = { job: string; exit: string | null; strict: boolean };
type View = { exits: Exit[]; jobs: Job[] };
type Rule = { match: { kind: "purpose"; purpose: string }; route: string; strict: boolean };
const labels: Record<string, string> = { youtube: "Watching and searching", "youtube.save": "Saving videos", "youtube.check": "Checking channels" };

export function YouTubeConnections({ person }: SettingsViewProps) {
  const [view, setView] = useState<View | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [error, setError] = useState("");
  const egress = createHomeConnectionsClient().egress!;
  const load = async () => {
    try {
      const [nextView, result] = await Promise.all([
        fetch("/api/connections/stack/youtube/exits").then(async (response) => { if (!response.ok) throw new Error("Check that the engine is running, then reload this page."); return response.json() as Promise<View>; }),
        egress.rules() as Promise<{ rules: Rule[] }>,
      ]);
      setView(nextView); setRules(result.rules.filter((rule) => rule.match?.kind === "purpose")); setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Check that the engine is running, then reload this page."); }
  };
  useEffect(() => { if (person.role === "owner" || person.role === "admin") void load(); }, [person.role]);
  if (person.role !== "owner" && person.role !== "admin") return null;
  async function choose(job: string, route: string) {
    setError("");
    try {
      if (route === "automatic") await egress.deleteRule(`purpose:${job}`);
      else await egress.putRule({ match: { kind: "purpose", purpose: job }, route, strict: rules.find((candidate) => candidate.match.purpose === job)?.strict ?? false });
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The route was not saved. Check that the engine is running, then try again."); }
  }
  return <Section heading="YouTube connections">
    {error ? <StatusCard kind="problem" title="That did not work" line={error} /> : null}
    {!view ? (error ? null : <p role="status">Loading routes…</p>) : <>
      {view.exits.map((exit) => <p key={exit.id}>{exit.id === "direct" ? "Home connection" : exit.name}: {exit.state === "resting" ? `resting until ${exit.resting_until ? new Date(exit.resting_until).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "later"}` : "healthy"}; today {exit.today}</p>)}
      {view.jobs.map((job) => {
        const rule = rules.find((candidate) => candidate.match.purpose === job.job);
        const current = job.exit === "direct" ? "the home connection" : job.exit ?? "nothing available";
        return <div key={job.job}><label>{labels[job.job] ?? "YouTube"}<Select value={rule?.route ?? "automatic"} onValueChange={(route) => void choose(job.job, route)}><SelectTrigger aria-label={labels[job.job] ?? "YouTube"}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="automatic">Automatic</SelectItem>{view.exits.filter((exit) => exit.id !== "direct").map((exit) => <SelectItem key={exit.id} value={exit.id}>{exit.name}</SelectItem>)}<SelectItem value="direct">Home connection</SelectItem></SelectContent></Select></label><p>Now using {current}</p></div>;
      })}
    </>}
  </Section>;
}
