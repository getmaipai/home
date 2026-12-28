// What happens when a provider refuses a linked account's sign-in. Its own module so sessions.ts can report it without importing the routes.
import { trigger } from "@/lib/notifications";
import { dataDir } from "@/lib/paths";
import { deleteMailIndex } from "./mailIndex";
import { listAccounts, markAccountFailing } from "./store";

/** Called when the provider refuses an account's secret: the local mail copy is deleted, an active row turns failing (once) and the
 * OWNER gets the declared notification - the person, never Repairs. Fire-and-forget like shares.ts: this must never fail or gain
 * latency because a notification attempt did, and the log line stays plain, without the secret. */
export async function reportAccountFailure(personId: string, id: string): Promise<void> {
  // Deleted even when another layer already marked the row expired: a refused account keeps no copy.
  deleteMailIndex({ dataDir, personId, accountId: id });
  if (!markAccountFailing(personId, id)) return;
  const row = listAccounts(personId).find((a) => a.id === id);
  const label = row?.label ?? row?.account ?? "A linked account";
  void trigger("account.failing", { label }, { personId }).catch((err: unknown) =>
    console.error(`[accounts] account.failing notification failed: ${(err as Error).message}`),
  );
}
