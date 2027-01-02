// The file panel of a Code session: the folder's tree (all files, or only the changed ones, narrowed by a filter), the files opened as tabs,
// and the open file as source or rendered markdown with Copy, Download and Ask about this file. Reading only: nothing here writes.
// Kit parts as they ship, laid out by this page (rule 9).
import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CodeView } from "@maipai/ui/src/elements/code-view";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { FileTree } from "@maipai/ui/src/elements/file-tree";
import { useCopyToClipboard } from "@maipai/ui/src/elements/hooks/use-copy-to-clipboard";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@maipai/ui/src/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@maipai/ui/src/ui/toggle-group";
import { MarkdownDocument } from "@/shell/pages/MarkdownDocument";
import { codeApi, type CodeSession } from "./codeApi";
import { codeErrorLine } from "./codeShared";
import { fileTreeOf, languageOf, type SessionActivity } from "./codeTranscript";
import { askAboutFile } from "./composerMention";
import { FilePreview } from "./FilePreview";
import { takeFileRequest, useFileRequest } from "./openFile";
import { useFileSearch } from "./useFileSearch";
import { changedNodes, filterNodes, leavesFolder, previewKind } from "./filesView";
import { Stack } from "./layout";

type Which = "all" | "changed";
interface Opened { paths: string[]; active: string | null; lines?: Record<string, number | undefined> }

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

export function FilesTab({ session, activity }: { session: CodeSession; activity: SessionActivity }) {
  const queryClient = useQueryClient();
  // The open files outlive this tab: leaving for Changes and coming back keeps them.
  const openKey = ["code-open-files", session.id];
  const [opened, setOpened] = useState<Opened>(() => queryClient.getQueryData<Opened>(openKey) ?? { paths: [], active: null });
  const keep = (next: Opened) => { setOpened(next); queryClient.setQueryData(openKey, next); };
  // A file named in the thread: open it, at its line when one was named.
  const asked = useFileRequest(session.id);
  useEffect(() => {
    if (!asked) return;
    takeFileRequest(asked);
    keep({ paths: opened.paths.includes(asked.path) ? opened.paths : [...opened.paths, asked.path], active: asked.path, lines: { ...opened.lines, [asked.path]: asked.line } });
  }, [asked]);
  const [which, setWhich] = useState<Which>("all");
  const [query, setQuery] = useState("");
  const tree = useQuery({ queryKey: ["code-tree", session.id, session.last_activity_at], queryFn: () => codeApi.tree(session.id), retry: false });
  const changes = useQuery({ queryKey: ["code-changes", session.id, session.last_activity_at], queryFn: () => codeApi.changes(session.id), retry: false });
  const found = useFileSearch(session.id, query, which === "all" && Boolean(tree.data?.truncated));

  const changed = changes.data?.available ? changedNodes(changes.data.files, activity.files.filter(leavesFolder)) : changedNodes([], activity.files);
  const all = tree.data && tree.data.entries.length > 0 ? tree.data.entries : fileTreeOf(activity.files.filter((path) => !leavesFolder(path)));
  const nodes = which === "changed" ? changed : all;
  const searchAll = which === "all" && Boolean(tree.data?.truncated) && query.trim() !== "";
  if (all.length === 0 && changed.length === 0 && !tree.isError) return <EmptyState icon="file-text" text={i18n._({ id: "The files in the folder show here.", message: "The files in the folder show here." })} />;
  // A tree that stopped at its cap cannot be filtered for what it left out, so the hub searches the folder.
  const shown = searchAll && found.entries.length > 0 ? fileTreeOf(found.entries.map((entry) => entry.path)) : filterNodes(nodes, query);

  const open = (path: string) => {
    if ((searchAll ? shown : nodes).find((node) => node.path === path)?.kind !== "file" && nodes.find((node) => node.path === path)?.kind !== "file") return;
    keep({ ...opened, paths: opened.paths.includes(path) ? opened.paths : [...opened.paths, path], active: path });
  };
  const close = (path: string) => {
    const at = opened.paths.indexOf(path);
    const paths = opened.paths.filter((p) => p !== path);
    keep({ ...opened, paths, active: paths[Math.min(at, paths.length - 1)] ?? null });
  };
  const tabName = (path: string) => opened.paths.some((other) => other !== path && baseName(other) === baseName(path)) ? path : baseName(path);

  return <Stack data-slot="code-files">
    <Input type="search" aria-label={i18n._({ id: "Filter files", message: "Filter files" })} placeholder={i18n._({ id: "Filter files", message: "Filter files" })} value={query} onChange={(event) => setQuery(event.target.value)} />
    <ToggleGroup type="single" variant="outline" value={which} onValueChange={(next) => { if (next === "all" || next === "changed") setWhich(next); }} aria-label={i18n._({ id: "Which files", message: "Which files" })}>
      <ToggleGroupItem value="all">{i18n._({ id: "All files", message: "All files" })}</ToggleGroupItem>
      <ToggleGroupItem value="changed">{i18n._({ id: "Changed", message: "Changed" })}</ToggleGroupItem>
    </ToggleGroup>
    {which === "all" && tree.isError ? <ErrorState title={codeErrorLine(tree.error, i18n._({ id: "Could not list the files. Try again.", message: "Could not list the files. Try again." }))} retrying={tree.isFetching} onRetry={() => void tree.refetch()} layout="inline" /> : null}
    {shown.length === 0
      ? <p className="text-body text-muted-foreground">{found.searching ? i18n._({ id: "Looking through the folder...", message: "Looking through the folder..." }) : query.trim() ? i18n._({ id: "No file matches.", message: "No file matches." }) : i18n._({ id: "No changes yet.", message: "No changes yet." })}</p>
      : <FileTree nodes={shown} live selectedPath={opened.active ?? undefined} onSelect={open} totalAdditions={session.changes.additions} totalDeletions={session.changes.deletions}
          summary={(count) => which === "changed"
            ? i18n._({ id: "{count, plural, one {# file changed} other {# files changed}}", message: "{count, plural, one {# file changed} other {# files changed}}", values: { count } })
            : i18n._({ id: "{count, plural, one {# file} other {# files}}", message: "{count, plural, one {# file} other {# files}}", values: { count } })} />}
    {which === "all" && tree.data?.truncated ? <p className="text-body text-muted-foreground">{!searchAll ? i18n._({ id: "Only the first files are listed. Type in the filter to search them all.", message: "Only the first files are listed. Type in the filter to search them all." }) : found.truncated ? i18n._({ id: "Only the first matches are listed. Type more of the name.", message: "Only the first matches are listed. Type more of the name." }) : null}</p> : null}
    {opened.active ? <Tabs value={opened.active} onValueChange={(path) => keep({ ...opened, active: path })}>
      <div className="max-w-full overflow-x-auto overflow-y-hidden">
        <TabsList aria-label={i18n._({ id: "Open files", message: "Open files" })}>
          {opened.paths.map((path) => <TabsTrigger key={path} value={path} title={path}>{tabName(path)}</TabsTrigger>)}
        </TabsList>
      </div>
      <TabsContent value={opened.active}>
        <OpenFile key={`${opened.active}:${opened.lines?.[opened.active] ?? ""}`} session={session} path={opened.active} line={opened.lines?.[opened.active]} onClose={() => close(opened.active!)} />
      </TabsContent>
    </Tabs> : null}
  </Stack>;
}

function OpenFile({ session, path, line, onClose }: { session: CodeSession; path: string; line?: number; onClose: () => void }) {
  const outside = leavesFolder(path);
  const [view, setView] = useState<"rendered" | "source">(line ? "source" : "rendered");
  const [asked, setAsked] = useState<"added" | "nowhere" | null>(null);
  const [noClipboard, setNoClipboard] = useState(false);
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  // A picture or PDF has no text to read; an HTML file has both, its preview and its source.
  const kind = previewKind(path);
  const textless = kind === "picture" || kind === "pdf";
  const file = useQuery({ queryKey: ["code-file", session.id, path, session.last_activity_at], queryFn: () => codeApi.file(session.id, path), enabled: !outside && !textless, retry: false });
  const resolved = file.data?.resolved ?? path;
  const rendered = isMarkdown(path) && view === "rendered";
  const drawn = !outside && kind !== null && (textless || view === "rendered");

  return <Stack gap="tight">
    <p className="truncate font-mono text-supporting text-muted-foreground" data-testid="code-file-path" title={resolved}>{resolved}</p>
    {outside ? <p role="alert" className="text-body text-status-warning-ink">{i18n._({ id: "{path} is outside the session's folder, so Home does not open it.", message: "{path} is outside the session's folder, so Home does not open it.", values: { path } })}</p> : null}
    {resolved !== path ? <p role="alert" className="text-body text-status-warning-ink">{i18n._({ id: "This is not the path you picked. You picked {path}; the file is at {resolved}.", message: "This is not the path you picked. You picked {path}; the file is at {resolved}.", values: { path, resolved } })}</p> : null}
    <Stack row gap="tight" className="flex-wrap items-center">
      {textless && !outside ? <Button type="button" size="sm" variant="ghost" onClick={() => setAsked(askAboutFile(session.id, path) ? "added" : "nowhere")}>{i18n._({ id: "Ask about this file", message: "Ask about this file" })}</Button> : null}
      {file.data && (isMarkdown(path) || kind === "html") ? <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={(next) => { if (next === "rendered" || next === "source") setView(next); }} aria-label={i18n._({ id: "Show as", message: "Show as" })}>
        <ToggleGroupItem value="rendered">{i18n._({ id: "Rendered", message: "Rendered" })}</ToggleGroupItem>
        <ToggleGroupItem value="source">{i18n._({ id: "Source", message: "Source" })}</ToggleGroupItem>
      </ToggleGroup> : null}
      {file.data ? <>
        <Button type="button" size="sm" variant="ghost" onClick={() => { if (navigator.clipboard) copyToClipboard(file.data.content); else setNoClipboard(true); }}>{isCopied ? i18n._({ id: "Copied", message: "Copied" }) : i18n._({ id: "Copy", message: "Copy" })}</Button>
        <Button asChild size="sm" variant="ghost"><a href={codeApi.downloadUrl(session.id, path)} download={baseName(path)}>{i18n._({ id: "Download", message: "Download" })}</a></Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setAsked(askAboutFile(session.id, path) ? "added" : "nowhere")}>{i18n._({ id: "Ask about this file", message: "Ask about this file" })}</Button>
      </> : null}
      <Button type="button" size="sm" variant="ghost" onClick={onClose}>{i18n._({ id: "Close file", message: "Close file" })}</Button>
    </Stack>
    {noClipboard ? <p role="status" className="text-supporting text-muted-foreground">{i18n._({ id: "This browser cannot copy here. Use Download instead.", message: "This browser cannot copy here. Use Download instead." })}</p> : null}
    {asked ? <p role="status" className="text-supporting text-muted-foreground">{asked === "added" ? i18n._({ id: "Added to your message.", message: "Added to your message." }) : i18n._({ id: "No message box is open for this session. Open the session, then try again.", message: "No message box is open for this session. Open the session, then try again." })}</p> : null}
    {file.isError ? <ErrorState title={codeErrorLine(file.error, i18n._({ id: "Could not open that file. Pick it again, or open another file.", message: "Could not open that file. Pick it again, or open another file." }))} retrying={file.isFetching} onRetry={() => void file.refetch()} layout="inline" /> : null}
    {drawn ? <FilePreview key={path} session={session} path={path} kind={kind} name={baseName(path)} onClose={onClose} /> : null}
    {file.data && !drawn ? (rendered ? <div data-slot="code-file-rendered"><MarkdownDocument text={file.data.content} /></div> : <CodeView code={file.data.content} language={languageOf(path)} filename={baseName(path)} {...(line ? { targetLine: line } : {})} />) : null}
  </Stack>;
}
