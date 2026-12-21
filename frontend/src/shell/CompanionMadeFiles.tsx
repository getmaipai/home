import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "@/lib/api";
import { formatRelative } from "@/lib/time";

// The files one companion made: finished pictures, videos and songs, newest state first as the activity feed returns them.

const MADE_KINDS = new Set(["picture", "video", "music"]);

function madeLink(row: { kind: string; id: string; conversation_id?: string | null }): string {
  if (row.conversation_id) return "/chat?conversation=" + encodeURIComponent(row.conversation_id);
  if (row.kind === "picture") return "/apps/image/create";
  if (row.kind === "video") return "/apps/video/create";
  return "/apps/audio/create?song=" + encodeURIComponent(row.id);
}

export function CompanionMadeFiles({ companionId, companionName }: { companionId: string; companionName: string }) {
  const query = useQuery({ queryKey: ["companion-made", companionId], queryFn: () => api.companionActivity(companionId) });
  const rows = (query.data?.activity ?? []).filter((row) => MADE_KINDS.has(row.kind) && row.state === "done");
  if (!rows.length) return null;
  return <section aria-label={i18n._({ id: "Made by this companion", message: "Made by this companion" })}>
    <h3 className="text-section font-semibold">{i18n._({ id: "Made by {name}", message: "Made by {name}", values: { name: companionName } })}</h3>
    <ul className="flex flex-col gap-2">
      {rows.map((row) => <li key={row.id} className="flex items-center gap-2"><Link to={madeLink(row)} className="text-row">{row.title}</Link><time dateTime={row.updated_at} className="text-supporting">{formatRelative(row.updated_at)}</time></li>)}
    </ul>
  </section>;
}
