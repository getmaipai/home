import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { ErrorBoundary } from "@maipai/ui/src/primitives/ErrorBoundary";
import type { Roster } from "@/lib/api";
import { LibraryStorage } from "@/shell/library/LibraryStorage";

function RegionRetryRow({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <p>{i18n._({ id: "Could not load this.", message: "Could not load this." })}</p>
      <Button variant="ghost" onClick={onRetry}>{i18n._({ id: "Try again", message: "Try again" })}</Button>
    </div>
  );
}

export function LibraryStorageRegion({ me }: { me: Roster }) {
  const [attempt, setAttempt] = useState(0);
  const queryClient = useQueryClient();
  const retry = async () => {
    await queryClient.invalidateQueries({ queryKey: ["storage-usage"] });
    await queryClient.refetchQueries({ queryKey: ["storage-usage"], type: "all" });
    setAttempt((value) => value + 1);
  };

  return (
    <ErrorBoundary key={attempt} fallback={<RegionRetryRow onRetry={retry} />}>
      <LibraryStorage me={me} />
    </ErrorBoundary>
  );
}
