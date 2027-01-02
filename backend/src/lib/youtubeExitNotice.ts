import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { forwardToStack } from "@/lib/stackChoicesForward";
import { trigger } from "@/lib/notifications";
import { hubTimeZone } from "@/lib/news/dayParts";

type Exit = { id: string; name: string; kind: "home" | "vpn"; state: "healthy" | "resting"; resting_until: string | null };
type Job = { job: string; exit: string | null; strict: boolean };
type View = { exits: Exit[]; jobs: Job[] };
type Previous = { rests: string[]; jobs: Record<string, string | null> };
const statePath = join(dataDir, "youtube-exit-notices.json");
let checking: Promise<void> | null = null;
const jobNames: Record<string, string> = { youtube: "watching and searching", "youtube.save": "saving videos", "youtube.check": "checking channels" };
const exitName = (view: View, id: string | null) => id === "direct" ? "the home connection" : id ?? "no available connection";

function readState(): Previous {
  try { return JSON.parse(readFileSync(statePath, "utf8")) as Previous; } catch { return { rests: [], jobs: {} }; }
}

export async function checkYouTubeExitNotices(): Promise<void> {
  if (checking) return checking;
  checking = (async () => {
    let view: View;
    try { view = (await forwardToStack("GET", "/stack/v1/youtube/exits")).body as View; } catch { return; }
    if (!Array.isArray(view?.exits) || !Array.isArray(view?.jobs)) return;
    const previous = readState();
    const rests = view.exits.filter((exit) => exit.state === "resting" && exit.resting_until).map((exit) => `${exit.id}|${exit.resting_until}`);
    const jobs = Object.fromEntries(view.jobs.map((job) => [job.job, job.exit]));
    for (const exit of view.exits) {
      if (exit.state === "resting" && exit.resting_until && !previous.rests.includes(`${exit.id}|${exit.resting_until}`)) {
        await trigger("youtube.exit_resting", { exit: exit.id === "direct" ? "the home connection" : exit.name, until: new Date(exit.resting_until).toLocaleString("en-US", { timeZone: hubTimeZone(), weekday: "short", hour: "numeric", minute: "2-digit" }) }, { repeatKey: `youtube.exit_resting:${exit.id}:${exit.resting_until}` });
      }
    }
    // Only a move away from a resting exit is news; an admin's own change is not.
    const resting = new Set(view.exits.filter((exit) => exit.state === "resting").map((exit) => (exit.id === "direct" ? "direct" : exit.name)));
    for (const job of view.jobs) {
      const before = previous.jobs[job.job];
      if (before && before !== job.exit && resting.has(before)) {
        await trigger("youtube.exit_changed", { job: jobNames[job.job] ?? "YouTube", exit: exitName(view, job.exit) });
      }
    }
    writeFileSync(statePath, JSON.stringify({ rests, jobs } satisfies Previous), { mode: 0o600 });
  })().finally(() => { checking = null; });
  return checking;
}

export function __resetYouTubeExitNoticesForTests() { checking = null; }
