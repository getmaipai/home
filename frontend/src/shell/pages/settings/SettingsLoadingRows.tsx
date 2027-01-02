// UI-SPEED-03: a Settings view that is still reading draws rows of the size it is about to show. A view that drew nothing while it
// loaded made the page jump when it arrived (the content below moved down by the height of the whole view).
import { i18n } from "@lingui/core";
import { Skeleton } from "@maipai/ui/src/ui/skeleton";

export function SettingsLoadingRows({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-label={i18n._({ id: "Loading", message: "Loading" })} data-slot="settings-loading-rows" className="flex min-w-0 flex-col gap-4">
      {Array.from({ length: rows }, (_, index) => <Skeleton key={index} shape="row" />)}
    </div>
  );
}
