import { i18n } from "@lingui/core";
// The plain storage meter: the person's own bytes by kind against their limit, from the same route the Storage page uses,
// so the two always agree. Identical files count once. Never another person's usage.
import { useQuery } from "@tanstack/react-query";
import { StorageBar, type StorageBarSegment } from "@maipai/ui/src/primitives/StorageBar";
import { ErrorBoundary } from "@maipai/ui/src/primitives/ErrorBoundary";
import { Button } from "@maipai/ui/src/ui/button";
import { Skeleton } from "@maipai/ui/src/ui/skeleton";
import { formatBytes } from "@maipai/ui/src/format";
import { api, type Roster } from "@/lib/api";

const KIND_LABELS: Record<string, string> = { image: "Pictures", video: "Videos", audio: "Songs", document: "Documents", story: "Stories", other: "Other" };
const ORDER = ["image", "video", "audio", "document", "story", "other"];

function LibraryStorageContent({ me }: { me: Roster }) {
  const usage = useQuery({ queryKey: ["storage-usage"], queryFn: () => api.storageUsage() });
  const people = usage.data?.people;
  const row = Array.isArray(people) ? people.find((person) => person.personId === me.id) : undefined;
  // UI-SPEED-03: the meter holds its space while it reads. It used to draw the error line until the answer came, then swap in
  // the meter, which pushed the sidebar footer up by 72 px.
  if (usage.isPending) return <section aria-busy="true" aria-label={i18n._({ id: "Storage", message: "Storage" })} data-slot="library-storage-loading" className="flex min-h-[194px] flex-col gap-3"><Skeleton shape="line" /><Skeleton shape="line" /><Skeleton shape="line" /></section>;
  if (usage.isError || !Array.isArray(people)) return <div><p className="text-base text-muted-foreground">{i18n._({ id: "Storage did not load. Check your connection, then try again.", message: "Storage did not load. Check your connection, then try again." })}</p><Button variant="ghost" onClick={() => void usage.refetch()}>{i18n._({ id: "Try again", message: "Try again" })}</Button></div>;
  if (!row) return null;
  const merged = new Map<string, number>();
  for (const entry of row.byKind) merged.set(entry.kind, (merged.get(entry.kind) ?? 0) + entry.bytes);
  const segments: StorageBarSegment[] = ORDER.filter((kind) => (merged.get(kind) ?? 0) > 0).map((kind) => ({ id: kind, label: KIND_LABELS[kind] ?? kind, bytes: merged.get(kind)! }));
  const capacity = row.capBytes > 0 ? row.capBytes : null;
  const full = capacity !== null && row.usageBytes >= capacity * 0.95;
  const child = me.role === "child";
  return (
    <section aria-label={i18n._({ id: "Storage", message: "Storage" })} className="flex flex-col gap-2" data-testid="library-storage">
      <p className="text-base font-medium">{capacity ? `${formatBytes(row.usageBytes)} of ${formatBytes(capacity)} used` : `${formatBytes(row.usageBytes)} used`}</p>
      <StorageBar segments={segments} capacityBytes={capacity} />
      <p className="text-base text-muted-foreground">{i18n._({ id: "Identical files count once.", message: "Identical files count once." })}</p>
      {full ? <p className="text-base">{child ? i18n._({ id: "Your storage is almost full. Ask a grown-up if you need more room.", message: "Your storage is almost full. Ask a grown-up if you need more room." }) : i18n._({ id: "Your storage is almost full. Delete some files, or raise the limit in Settings, System, Storage and backups.", message: "Your storage is almost full. Delete some files, or raise the limit in Settings, System, Storage and backups." })}</p> : null}
    </section>
  );
}

export function LibraryStorage({ me }: { me: Roster }) {
  return <ErrorBoundary region={{ label: "Storage" }}><LibraryStorageContent me={me} /></ErrorBoundary>;
}
