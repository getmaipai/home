import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { i18n } from "@/i18n";
import { Card, CardContent } from "@maipai/ui/src/ui/card";
import { Progress } from "@maipai/ui/src/ui/progress";
import { StepList, type StepListState } from "@maipai/ui/src/elements/step-list";
import { useIsDark } from "@/shell/ThemeToggle";

// While Home updates, the installer serves a placeholder on Home's own port. A window that was already open keeps its old
// screen and every click fails. This asks the placeholder's status route (see scripts/lib/install-progress/server.ts); when it
// answers, the whole window blurs, stops taking clicks and shows the update's progress. When the real hub is back the route
// stops answering the placeholder's JSON, and the page reloads onto the new version.
const ROUTE = "/__install-progress.json";
const POLL_MS = 3000;

// The installer names the steps once (scripts/install.sh) and this card and the placeholder page both draw them.
export type UpdateStatus = { state?: string; percent?: number; message?: string; title?: string; hint?: string; step?: string; steps?: { id: string; label: string }[] };

/** The placeholder's status when `text` is the placeholder's JSON, otherwise null (the real hub, or any other answer). */
export function parseUpdateStatus(text: string): UpdateStatus | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object" && parsed.installProgress === true) return parsed as UpdateStatus;
  } catch { /* not JSON: the real hub's page */ }
  return null;
}

// The brand mark has to be in hand before an update starts: while one runs, the placeholder answers every path with its own page.
function useBrandMark(): string | null {
  const dark = useIsDark();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    void (async () => {
      try {
        const response = await fetch(`/brand/maipai-home-icon-${dark ? "dark" : "light"}.png`);
        if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) return;
        const blob = await response.blob();
        if (!stopped) setUrl(URL.createObjectURL(blob));
      } catch { /* loaded in the middle of an update: the card shows without the mark */ }
    })();
    return () => { stopped = true; };
  }, [dark]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return url;
}

export function UpdateOverlay() {
  const mark = useBrandMark();
  const [status, setStatus] = useState<UpdateStatus | null>(null);

  useEffect(() => {
    let stopped = false;
    let wasUpdating = false;
    async function tick() {
      if (document.visibilityState === "hidden" && !wasUpdating) return;
      let next: UpdateStatus | null = null;
      let answered = false;
      try {
        const response = await fetch(ROUTE, { cache: "no-store" });
        next = parseUpdateStatus(await response.text());
        answered = true;
      } catch { /* hub down between placeholder and real service: keep what is showing */ }
      if (stopped) return;
      if (next) { wasUpdating = true; setStatus(next); if (next.state === "done") window.setTimeout(() => window.location.reload(), 900); return; }
      if (answered && wasUpdating) { window.location.reload(); return; }
      if (answered) setStatus(null);
    }
    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);
    return () => { stopped = true; window.clearInterval(timer); };
  }, []);

  const active = status !== null;
  useEffect(() => {
    const root = document.getElementById("root");
    if (!root || !active) return;
    root.setAttribute("inert", "");
    return () => root.removeAttribute("inert");
  }, [active]);

  if (!status) return null;
  const failed = status.state === "failed";
  const percent = Math.max(2, Math.min(100, Math.round(Number(status.percent) || 0)));
  const title = failed
    ? i18n._({ id: "The update did not finish", message: "The update did not finish" })
    : i18n._({ id: "Updating MaiPai Home", message: "Updating MaiPai Home" });
  const reloads = i18n._({ id: "This window reloads by itself when the update is ready.", message: "This window reloads by itself when the update is ready." });
  const step = status.message?.trim() ?? "";
  // The installer's last step line already says the page reloads; say it once.
  const showReloads = !failed && !/reloads by itself/i.test(step);
  const steps = status.steps ?? [];
  const current = steps.findIndex((s) => s.id === status.step);
  const rows = steps.map((s, i) => ({ ...s, state: (status.state === "done" || i < current ? "done" : i === current ? "active" : "pending") as StepListState }));
  const note = failed ? status.hint?.trim() : showReloads ? reloads : "";
  return createPortal(
    <div role="alertdialog" aria-modal="true" aria-labelledby="update-overlay-title" className="fixed inset-0 z-[2147483000] grid place-items-center bg-background/60 p-4 backdrop-blur-md">
      <div className="w-full max-w-md">
        <Card>
          <CardContent>
            <div className="flex flex-col gap-6">
            <div className="flex flex-col items-center gap-3 text-center">
              {mark && <img src={mark} alt="" className="size-14" />}
              <h2 id="update-overlay-title" className="whitespace-nowrap text-section font-medium">{title}</h2>
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-4 text-body">
                <p className="min-w-0 text-pretty">{step}</p>
                <span className="shrink-0 tabular-nums text-muted-foreground">{percent}%</span>
              </div>
              <Progress value={percent} aria-labelledby="update-overlay-title" />
            </div>
            {rows.length > 0 && <StepList steps={rows} />}
            {note && <p className="text-pretty text-center text-supporting text-muted-foreground">{note}</p>}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>,
    document.body,
  );
}
