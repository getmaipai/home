import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { i18n } from "@/i18n";

// While Home updates, the installer serves a placeholder on Home's own port. A window that was already open keeps its old
// screen and every click fails. This asks the placeholder's status route (see scripts/lib/install-progress/server.ts); when it
// answers, the whole window blurs, stops taking clicks and shows the update's progress. When the real hub is back the route
// stops answering the placeholder's JSON, and the page reloads onto the new version.
const ROUTE = "/__install-progress.json";
const POLL_MS = 3000;

export type UpdateStatus = { state?: string; percent?: number; message?: string; title?: string };

/** The placeholder's status when `text` is the placeholder's JSON, otherwise null (the real hub, or any other answer). */
export function parseUpdateStatus(text: string): UpdateStatus | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object" && parsed.installProgress === true) return parsed as UpdateStatus;
  } catch { /* not JSON: the real hub's page */ }
  return null;
}

export function UpdateOverlay() {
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
  const line = status.message || i18n._({ id: "This window reloads by itself when the update is ready.", message: "This window reloads by itself when the update is ready." });
  return createPortal(
    <div role="alertdialog" aria-modal="true" aria-labelledby="update-overlay-title" className="fixed inset-0 z-[2147483000] grid place-items-center bg-background/60 p-4 backdrop-blur-md">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-card-foreground shadow-lg">
        <h2 id="update-overlay-title" className="text-title font-medium">{title}</h2>
        <p className="mt-1 text-body text-muted-foreground">{line}</p>
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-5 h-2.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary transition-[width] duration-700" style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-1.5 text-supporting text-muted-foreground">{percent}%</p>
      </div>
    </div>,
    document.body,
  );
}
