// A picture, PDF or HTML file of the session's folder. The hub sends only listed types (lib/codingFilePreview.ts): a picture is an <img>, a PDF is the
// kit's reader drawing on a canvas, and HTML sits still in a frame with an empty sandbox (no script, no same origin).
import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { Card } from "@maipai/ui/src/primitives/Card";
import { Reader } from "@maipai/ui/src/primitives/Reader";
import { codeApi, type CodeSession } from "./codeApi";
import { codeErrorLine } from "./codeShared";
import type { PreviewKind } from "./filesView";
import { Stack } from "./layout";

export function FilePreview({ session, path, kind, name, onClose }: { session: CodeSession; path: string; kind: PreviewKind; name: string; onClose: () => void }) {
  const file = useQuery({ queryKey: ["code-preview", session.id, path, session.last_activity_at], queryFn: () => codeApi.preview(session.id, path), retry: false });
  const [address, setAddress] = useState<string>();
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (kind !== "picture" || !file.data) return;
    const made = URL.createObjectURL(file.data);
    setAddress(made); setBroken(false);
    return () => URL.revokeObjectURL(made);
  }, [kind, file.data]);
  const [page, setPage] = useState<string>();
  useEffect(() => { if (kind === "html" && file.data) void file.data.text().then(setPage); }, [kind, file.data]);

  const failed = i18n._({ id: "Could not show that file. Open it on the computer instead.", message: "Could not show that file. Open it on the computer instead." });
  const error = file.isError ? <ErrorState title={codeErrorLine(file.error, failed)} retrying={file.isFetching} onRetry={() => void file.refetch()} layout="inline" />
    : broken ? <ErrorState title={failed} retrying={false} layout="inline" /> : null;
  return <Stack gap="tight">
    {error}
    {error || !file.data ? null
      : kind === "pdf" ? <Reader src={codeApi.previewUrl(session.id, path)} format="pdf" title={name} onClose={onClose} />
      : kind === "picture" ? (address ? <img src={address} alt={name} className="max-w-full" onError={() => setBroken(true)} /> : null)
      : page === undefined ? null : <Card><iframe title={i18n._({ id: "Preview of {name}", message: "Preview of {name}", values: { name } })} sandbox="" srcDoc={page} className="h-[60vh] w-full" /></Card>}
  </Stack>;
}
