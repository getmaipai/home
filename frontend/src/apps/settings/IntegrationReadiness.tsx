// INTEGRATION-READY-03 (c): one card that shows what Home can reach for the person right now, in the hub's own words.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Item, ItemContent, ItemGroup, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { accountsApi, type ReadinessRow } from "@/apps/settings/accountsApi";

/** The integration's name as the rest of Settings writes it. An unknown kind keeps its raw name. */
function kindLabel(kind: string): string {
  const labels: Record<string, string> = {
    mail: i18n._({ id: "Mail", message: "Mail" }),
    calendar: i18n._({ id: "Calendar", message: "Calendar" }),
    contacts: i18n._({ id: "Contacts", message: "Contacts" }),
    smart_home: i18n._({ id: "Smart home", message: "Smart home" }),
    photos: i18n._({ id: "Photos", message: "Photos" }),
    media: i18n._({ id: "Media", message: "Media" }),
    camera_events: i18n._({ id: "Camera events", message: "Camera events" }),
    family_files: i18n._({ id: "Family files", message: "Family files" }),
    places: i18n._({ id: "Places", message: "Places" }),
    printer: i18n._({ id: "Printer", message: "Printer" }),
    browser: i18n._({ id: "Browser", message: "Browser" }),
  };
  return labels[kind] ?? kind;
}

/** The badge's word for the row's state, in the person's language. */
function stateWord(state: ReadinessRow["state"]): string {
  const words: Record<ReadinessRow["state"], string> = {
    READY: i18n._({ id: "Ready", message: "Ready" }),
    NOT_SET_UP: i18n._({ id: "Not set up", message: "Not set up" }),
    NEEDS_RECONNECT: i18n._({ id: "Needs reconnect", message: "Needs reconnect" }),
    NOT_AVAILABLE_FOR_YOU: i18n._({ id: "Not available for you", message: "Not available for you" }),
  };
  return words[state];
}

const badgeVariant = (state: ReadinessRow["state"]): "secondary" | "destructive" | "outline" =>
  state === "READY" ? "secondary" : state === "NEEDS_RECONNECT" ? "destructive" : "outline";

/** Settings > My account > Connected accounts: the readiness of every connection Home knows about, in the hub's order. */
export function IntegrationReadinessRows() {
  const query = useQuery({ queryKey: ["accounts-readiness"], queryFn: accountsApi.readiness });
  return <div className="flex flex-col gap-4">
    <Card><CardHeader>
      <CardTitle>{i18n._({ id: "What Home can reach for you", message: "What Home can reach for you" })}</CardTitle>
      <CardDescription>{i18n._({ id: "The state of each connection, in the same words Home uses in chat.", message: "The state of each connection, in the same words Home uses in chat." })}</CardDescription>
    </CardHeader><CardContent>
      <AsyncState data={query.data?.rows} error={query.isError} isFetching={query.isFetching} onRetry={() => void query.refetch()} errorMessage={i18n._({ id: "Could not load what Home can reach for you.", message: "Could not load what Home can reach for you." })} loadingLabel={i18n._({ id: "Loading connections", message: "Loading connections" })} isEmpty={(rows) => rows.length === 0} emptyText={i18n._({ id: "No connections to show yet.", message: "No connections to show yet." })}>
        {(rows) => <ItemGroup variant="card" aria-label={i18n._({ id: "What Home can reach for you", message: "What Home can reach for you" })}>{rows.map((row, index) => <Item key={row.kind}>
          <ItemContent>
            <ItemTitle>{kindLabel(row.kind)} <Badge variant={badgeVariant(row.state)}>{stateWord(row.state)}</Badge></ItemTitle>
            {row.words.trim() === "" ? null : <p className="text-supporting text-muted-foreground">{row.words}</p>}
          </ItemContent>
          {index < rows.length - 1 ? <ItemSeparator variant="inset" /> : null}
        </Item>)}</ItemGroup>}
      </AsyncState>
    </CardContent></Card>
  </div>;
}

