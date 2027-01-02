// What left this home for an outside coding agent. A person sees their own sends (agent, time, size, never the words); owners and admins see
// counts per day and company that name no person and no session (RULES 6a). The hub decides who may read each.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/ui/card";
import { request } from "@/lib/api";
import { formatRelative } from "@/lib/format";

const t = (message: string, values?: Record<string, string | number>) => i18n._({ id: message, message, values });

interface OutsideSend { id: string; session_id: string; worker: "claude-code" | "codex" | "claude-api"; bytes: number; attachments: number; at: string }
interface OutsideCount { day: string; provider: "anthropic" | "openai"; sends: number; bytes: number }

const WORKERS = { "claude-code": "Claude Code", codex: "Codex", "claude-api": "Claude API" } as const;
const PROVIDERS = { anthropic: "Anthropic", openai: "OpenAI" } as const;
const size = (bytes: number): string => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const quiet = "text-supporting text-muted-foreground";

function Trail({ title, about, empty, failed, loading, rows }: { title: string; about: string; empty: string; failed: boolean; loading: boolean; rows: { key: string; node: React.ReactNode }[] }) {
  return (
    <div data-slot="outside-trail">
      <Card>
        <CardHeader><CardTitle>{title}</CardTitle><CardDescription>{about}</CardDescription></CardHeader>
        <CardContent>
          {failed ? <p role="status" className={quiet}>{t("Could not load this. Check that Home is running, then reopen this page.")}</p>
            : loading ? <p className={quiet}>{t("Loading.")}</p>
            : rows.length === 0 ? <p className={quiet}>{empty}</p>
            : <ul className="flex flex-col gap-1">{rows.map((row) => <li key={row.key} className="text-body">{row.node}</li>)}</ul>}
        </CardContent>
      </Card>
    </div>
  );
}

export function OutsideSends() {
  const sends = useQuery({ queryKey: ["outside-sends"], queryFn: () => request<{ sends: OutsideSend[] }>("/api/code/outside/sends?limit=20"), retry: false });
  const rows = (sends.data?.sends ?? []).map((send) => {
    const files = send.attachments === 0 ? "" : send.attachments === 1 ? `, ${t("1 attached file")}` : `, ${t("{count} attached files", { count: send.attachments })}`;
    return { key: send.id, node: <Link className="underline" to={`/apps/code/${send.session_id}`}>{`${WORKERS[send.worker]} · ${formatRelative(send.at)} · ${size(send.bytes)}${files}`}</Link> };
  });
  return <Trail title={t("Sent to outside agents")} about={t("Your last 20 messages that left this home. Only the time and size are kept here.")} empty={t("Nothing has been sent to an outside agent.")} failed={sends.isError} loading={sends.isPending} rows={rows} />;
}

export function OutsideCounts() {
  const counts = useQuery({ queryKey: ["outside-counts"], queryFn: () => request<{ days: OutsideCount[] }>("/api/code/admin/outside/counts"), retry: false });
  const rows = [...(counts.data?.days ?? [])].sort((a, b) => b.day.localeCompare(a.day)).slice(0, 30).map((row) => ({
    key: `${row.day}:${row.provider}`,
    node: `${row.day} · ${PROVIDERS[row.provider]} · ${row.sends === 1 ? t("1 message") : t("{count} messages", { count: row.sends })} · ${size(row.bytes)}`,
  }));
  return <Trail title={t("Messages sent to outside companies")} about={t("Counts for the whole home, by day. No names and no words.")} empty={t("Nothing has been sent yet.")} failed={counts.isError} loading={counts.isPending} rows={rows} />;
}
