import { i18n } from "@lingui/core";
import { Fragment } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/ui/card";
import { Item, ItemContent, ItemGroup, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { api, ApiError, isOwnerOrAdminRole, type Roster } from "@/lib/api";
import { adminConnectionsApi, adultRows } from "@/apps/settings/agentAdminApi";
import { OutsideCounts } from "@/apps/settings/OutsideTrail";

const t = (message: string, values?: Record<string, string>) => i18n._({ id: message, message, values });

/** Settings > Who is connected (owners and admins): per adult, whether Claude Code and Codex are connected. Yes or no only: no usage, no last-used time (RULES 6a). */
export function AgentAdminStatus({ person }: { person: Pick<Roster, "role"> }) {
  const admin = isOwnerOrAdminRole(person.role);
  const people = useQuery({ queryKey: ["people"], queryFn: api.people, enabled: admin, retry: false });
  const roster = people.data ?? [];
  const connections = useQuery({ queryKey: ["admin-agent-connections", roster.length], queryFn: adminConnectionsApi.list, enabled: admin && people.isSuccess, retry: false });
  if (!admin) return null;

  const names = new Map(roster.map((p) => [p.id, p.display_name]));
  const rows = adultRows(connections.data ?? [], roster);
  const forbidden = connections.error instanceof ApiError && connections.error.status === 403;
  const failed = people.isError || connections.isError;

  return (
    <>
    <section aria-label={t("Who is connected")}>
      <Card>
        <CardHeader>
          <CardTitle>{t("Who is connected")}</CardTitle>
          <CardDescription>
            {t("Whether each adult has connected Claude Code and Codex.")}{" "}
            <Link className="underline" to="/settings/devices/computers">{t("See what was asked and run")}</Link>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {forbidden ? <p className="text-supporting text-muted-foreground">{t("Only owners and admins can see this. Ask an owner to change your role if you need it.")}</p>
            : failed ? <p className="text-supporting text-muted-foreground">{t("Could not load who is connected. Check that Home is running, then reopen this page.")}</p>
            : rows.length === 0 ? <p className="text-supporting text-muted-foreground">{connections.isSuccess ? t("Nobody has coding on.") : t("Loading.")}</p> : (
              <ItemGroup variant="card">
                {rows.map((row, index) => (
                  <Fragment key={row.person_id}>
                    {index > 0 ? <ItemSeparator variant="inset" /> : null}
                    <Item size="setting" data-testid={`agent-status-${names.get(row.person_id)!.toLowerCase()}`}>
                      <ItemContent>
                        <ItemTitle>{names.get(row.person_id)}</ItemTitle>
                        <div className="flex flex-wrap gap-2">
                          {([["Claude Code", row.claude_code], ["Codex", row.codex]] as const).map(([name, on]) => (
                            <Badge key={name} variant={on ? "secondary" : "outline"} tone={on ? "success" : "default"}>
                              {t("{worker}: {state}", { worker: t(name), state: on === null ? t("Not checked") : on ? t("Connected") : t("Not connected") })}
                            </Badge>
                          ))}
                        </div>
                      </ItemContent>
                    </Item>
                  </Fragment>
                ))}
              </ItemGroup>
            )}
        </CardContent>
      </Card>
    </section>
    <OutsideCounts />
    </>
  );
}
