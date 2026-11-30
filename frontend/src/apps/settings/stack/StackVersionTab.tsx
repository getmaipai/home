// STACK-SELFUPDATE-HOME-01: Settings, Stack, Maintain, Stack version. The Stack owns the page (`StackSelfUpdate` in `@maipai/ui`); Home mounts it over its
// forwarder. The tab is already admin-only and the forwarder refuses anyone else.
import { useMemo } from "react";
import { StackSelfUpdate } from "@maipai/ui/src/stack/StackSelfUpdate";
import { createHomeSelfUpdateClient } from "@/lib/stackSelfUpdateClient";

export function StackVersionTab() {
  const client = useMemo(() => createHomeSelfUpdateClient(), []);
  return (
    <section className="flex min-w-0 flex-col gap-4" data-testid="stack-version-tab">
      <StackSelfUpdate client={client.selfUpdate!} />
    </section>
  );
}
