import { i18n } from "@lingui/core";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { DialogSection } from "@maipai/ui/src/ui/dialog";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, type RuntimeSkillDetail } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { flowErrorText } from "@/shell/pages/companionFlow/errors";

/** HOME-10: the earlier saves of this skill (all of them), a read-only look at one, and Restore, which saves the old text as a new version so nothing is lost. */
const historyKey = (id: string) => ["runtime-skills", id, "versions"] as const;

/** Undo for a correction said in chat: restores the text from just before the latest save. */
export function useUndoCorrection(skillId: string | null, corrected: boolean, onRestored: (skill: RuntimeSkillDetail) => void, onError: (message: string) => void) {
  const client = useQueryClient();
  const list = useQuery({ queryKey: historyKey(skillId ?? ""), queryFn: () => api.runtimeSkillVersions(skillId!), enabled: skillId !== null && corrected, retry: false });
  const previous = Array.isArray(list.data?.versions) ? list.data.versions[0] : undefined;
  const undo = useMutation({
    mutationFn: () => api.restoreRuntimeSkillVersion(skillId!, previous!.id),
    onSuccess: async (skill) => { onError(""); onRestored(skill); await client.invalidateQueries({ queryKey: ["runtime-skills"] }); },
    onError: (e) => onError(flowErrorText(e)),
  });
  return { ready: previous !== undefined && !undo.isPending, run: () => undo.mutate() };
}

export function RuntimeSkillHistory({ skillId, onRestored }: { skillId: string; onRestored: (skill: RuntimeSkillDetail) => void }) {
  const client = useQueryClient();
  const list = useQuery({ queryKey: historyKey(skillId), queryFn: () => api.runtimeSkillVersions(skillId), retry: false });
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const detail = useQuery({ queryKey: [...historyKey(skillId), openId], queryFn: () => api.runtimeSkillVersion(skillId, openId!), enabled: openId !== null, retry: false });
  const restore = useMutation({
    mutationFn: (versionId: string) => api.restoreRuntimeSkillVersion(skillId, versionId),
    onSuccess: async (skill) => { setOpenId(null); setError(""); onRestored(skill); await client.invalidateQueries({ queryKey: ["runtime-skills"] }); },
    onError: (e) => setError(flowErrorText(e)),
  });
  const versions = Array.isArray(list.data?.versions) ? list.data.versions : [];
  const fields = detail.data?.fields;
  return (
    <>
    <DialogSection title={i18n._({ id: "History", message: "History" })}>
      {list.isError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={flowErrorText(list.error)} /> : null}
      {!list.isError && versions.length === 0 ? <p className="text-body text-muted-foreground">{i18n._({ id: "No earlier versions yet. Each time you save, the one before it is kept here.", message: "No earlier versions yet. Each time you save, the one before it is kept here." })}</p> : null}
      <ul className="flex flex-col gap-2">
        {versions.map((version) => <li key={version.id} className="flex flex-col gap-2 rounded-xl border p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-body font-medium">{version.saved_at ? formatDateTime(version.saved_at, { second: "2-digit" }) : i18n._({ id: "Earlier", message: "Earlier" })}{version.by_name ? ` · ${version.by_name}` : ""}</p>
              <p className="truncate text-caption text-muted-foreground">{version.name}</p>
            </div>
            <Button variant="outline" shape="pill" aria-expanded={openId === version.id} onClick={() => setOpenId(openId === version.id ? null : version.id)}>{openId === version.id ? i18n._({ id: "Hide", message: "Hide" }) : i18n._({ id: "Preview version", message: "Preview version" })}</Button>
          </div>
          {openId === version.id ? <div className="flex flex-col gap-2" data-testid="skill-version-preview">
            {detail.isLoading ? <p className="text-body text-muted-foreground">{i18n._({ id: "Loading", message: "Loading" })}</p> : null}
            {fields?.when_to_use ? <p className="text-body"><span className="font-medium">{i18n._({ id: "When to use it", message: "When to use it" })}: </span>{fields.when_to_use}</p> : null}
            {fields?.instructions ? <p className="whitespace-pre-wrap text-body">{fields.instructions}</p> : null}
            <Button variant="secondary" shape="pill" disabled={restore.isPending || !fields} onClick={() => restore.mutate(version.id)}>{restore.isPending ? i18n._({ id: "Restoring", message: "Restoring" }) : i18n._({ id: "Restore this version", message: "Restore this version" })}</Button>
          </div> : null}
        </li>)}
      </ul>
      {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
    </DialogSection>
    </>
  );
}
