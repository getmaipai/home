import { useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ChatAgeBandContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";

/** Coding is a per-person capability, off unless the hub says this adult may use it (children and teens never). Phase 1 reads the
 * existing coding-access answer; no new permission storage. Unknown while loading counts as off, so nothing flashes in. */
export function useCodingOn(): boolean {
  const person = useContext(WakeWordPersonContext);
  const adult = useContext(ChatAgeBandContext) === "adult";
  const access = useQuery({ queryKey: ["coding-access", person?.id], queryFn: api.codingAccess, enabled: adult && Boolean(person?.id), retry: false, staleTime: 60_000 });
  return adult && access.data?.allowed === true;
}
