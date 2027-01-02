// The name search over a session's whole folder, asked once the typing pauses. The file filter and the composer's @ list both read it,
// because the tree the panel loads stops at a cap.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { codeApi, type TreeEntry } from "./codeApi";

const PAUSE_MS = 150;

export function useFileSearch(sessionId: string, query: string, enabled: boolean): { entries: readonly TreeEntry[]; searching: boolean; truncated: boolean } {
  const wanted = enabled ? query.trim() : "";
  const [asked, setAsked] = useState("");
  useEffect(() => { const timer = setTimeout(() => setAsked(wanted), PAUSE_MS); return () => clearTimeout(timer); }, [wanted]);
  const found = useQuery({ queryKey: ["code-file-search", sessionId, asked], queryFn: () => codeApi.search(sessionId, asked), enabled: asked !== "" && wanted !== "", retry: false });
  // Until the answer for these words is here, the caller keeps what it has rather than another word's results.
  const current = wanted !== "" && asked === wanted;
  return { entries: current ? found.data?.entries ?? [] : [], searching: wanted !== "" && (!current || found.isFetching), truncated: current && Boolean(found.data?.truncated) };
}
