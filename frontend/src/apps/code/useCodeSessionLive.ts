import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { heldCursor, joinSessionStore, seedTail } from "./codeSessionStore";

/** Keep a coding session live for this screen: it joins the session's one stream (opened by whichever screen asks first) and leaves on unmount. */
export function useCodeSessionLive(id: string | null | undefined, enabled = true): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!id || !enabled) return;
    let left = false; let leave: (() => void) | null = null;
    const held = heldCursor(client, id);
    if (held > 0) leave = joinSessionStore(id, client, held);
    else void seedTail(client, id).catch(() => 0).then((cursor) => { if (!left) leave = joinSessionStore(id, client, cursor); });
    return () => { left = true; leave?.(); };
  }, [id, enabled, client]);
}
