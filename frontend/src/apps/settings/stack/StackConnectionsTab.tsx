// CONN-UI-03: Settings, Stack, Maintain, Connections. The Stack owns the page (`StackConnectionsPage` in `@maipai/ui`); Home mounts it over its
// forwarder. The tab is already admin-only and the forwarder refuses anyone else.
import { useMemo } from "react";
import { StackConnectionsPage } from "@maipai/ui/src/stack/StackConnectionsPage";
import { createHomeConnectionsClient } from "@/lib/stackConnectionsClient";

export function StackConnectionsTab() {
  // One client per mounted page: the shared page keeps one cache per client object.
  const client = useMemo(() => createHomeConnectionsClient(), []);
  return (
    <section className="flex min-w-0 flex-col gap-4" data-testid="stack-connections-tab">
      <StackConnectionsPage client={client} />
    </section>
  );
}
