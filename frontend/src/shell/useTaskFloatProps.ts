import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { TaskFloatJob } from "@maipai/ui/src/elements/task-float";
import { ACTIVITY_PATH } from "@/shell/activity";
import { useActivityFeed } from "@/shell/activityFeed";

export function useTaskFloatProps(enabled: boolean) {
  const feed = useActivityFeed(enabled);
  const location = useLocation();
  const navigate = useNavigate();
  const [hiddenFor, setHiddenFor] = useState<string[]>([]);
  const running = feed.items.filter((item) => item.state === "waiting" || item.state === "making");
  const front = running[0];

  useEffect(() => {
    const active = new Set(running.map((item) => item.id));
    setHiddenFor((current) => {
      const next = current.filter((id) => active.has(id));
      return next.length === current.length ? current : next;
    });
  }, [feed.items]);

  const onStop = useCallback((id: string) => {
    setHiddenFor((current) => current.includes(id) ? current : [...current, id]);
  }, []);

  const jobs: TaskFloatJob[] = running.map((item) => ({
    id: item.id,
    title: item.title,
    ...(item.percent == null ? {} : { progress: item.percent }),
    state: item.kind === "chat_ask" ? "waiting" : "running",
    ...(item.thumbnailUrl ? { previewUrl: item.thumbnailUrl } : {}),
  }));

  return {
    visible: enabled && Boolean(front) && !hiddenFor.includes(front?.id ?? "") && location.pathname !== ACTIVITY_PATH && `${location.pathname}${location.search}` !== front?.href && location.pathname !== front?.href,
    jobs,
    onOpen: () => navigate(front?.href ?? "/activity"),
    onStop,
  };
}
