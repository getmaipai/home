import { i18n } from "@lingui/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { NoteEditor } from "@maipai/ui/src/elements/note-editor";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Chip } from "@maipai/ui/src/primitives/Chip";
import { DetailPane } from "@maipai/ui/src/primitives/DetailPane";
import { DestructiveConfirm } from "@maipai/ui/src/primitives/DestructiveConfirm";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { List } from "@maipai/ui/src/primitives/List";
import { Page } from "@maipai/ui/src/primitives/Page";
import { SplitView } from "@maipai/ui/src/primitives/SplitView";
import { api, ApiError, isOwnerOrAdminRole, type NoteDetail, type NoteSummary, type Roster } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { PageSkeleton } from "@maipai/ui/src/primitives/PageSkeleton";
import { NoteHistory } from "./NoteHistory";
import { NoteSuggestions } from "./NoteSuggestions";
import { useNotesAccess } from "./useNotesAccess";

type Scope = "person" | "household";
type SaveState = "saved" | "saving" | "unsaved" | "error";
interface Draft { key: string; scope: Scope; title: string; body: string; hash: string; writable: boolean; saveState: SaveState; conflict: boolean; error?: string }

const NEW_KEY = "new";
const SEARCH_DELAY_MS = 250;

function NotAllowed() {
  return <Page title={i18n._({ id: "Notes", message: "Notes" })}><EmptyState icon="lock" text={i18n._({ id: "Notes are not available for you. They are for the adults in your home, and an admin can switch them on. Ask an admin if you need them.", message: "Notes are not available for you. They are for the adults in your home, and an admin can switch them on. Ask an admin if you need them." })} /></Page>;
}

export function NotesPage({ person }: { person: Roster }) {
  const access = useNotesAccess(person);
  const allowed = access === true;
  const client = useQueryClient();
  const canWriteHousehold = isOwnerOrAdminRole(person.role);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("person");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const draftRef = useRef<Draft | null>(null);
  draftRef.current = draft;
  const openCounter = useRef(0);

  useEffect(() => { const id = setTimeout(() => setQuery(typed.trim()), SEARCH_DELAY_MS); return () => clearTimeout(id); }, [typed]);

  const list = useQuery({ queryKey: ["notes", "list"], queryFn: () => api.notes(), enabled: allowed, retry: false });
  const suggestions = useQuery({ queryKey: ["notes", "proposals"], queryFn: () => api.noteProposals(), enabled: allowed, retry: false });
  const found = useQuery({ queryKey: ["notes", "search", query], queryFn: () => api.notesSearch(query), enabled: allowed && query !== "", retry: false });
  const forbidden = list.error instanceof ApiError && list.error.status === 403;

  const shown: NoteSummary[] = useMemo(() => (query ? found.data?.notes : list.data?.notes) ?? [], [query, found.data, list.data]);
  const everyNote = list.data?.notes ?? [];
  const hasHousehold = canWriteHousehold || everyNote.some((note) => note.scope === "household");
  const visible = useMemo(() => shown.filter((note) => !hasHousehold || note.scope === scope), [shown, hasHousehold, scope]);

  const refreshLists = useCallback(() => client.invalidateQueries({ queryKey: ["notes"] }), [client]);

  const load = useCallback(async (id: string) => {
    const mine = ++openCounter.current;
    setOpening(true); setOpenError(null); setShowHistory(false); setShowSuggestions(false);
    try {
      const note: NoteDetail = await api.note(id);
      if (mine !== openCounter.current) return;
      setDraft({ key: note.id, scope: note.scope, title: note.title, body: note.body, hash: note.hash, writable: note.writable, saveState: "saved", conflict: false });
    } catch (error) {
      if (mine !== openCounter.current) return;
      setDraft(null);
      setOpenError(`${errorLine(error, i18n._({ id: "Could not open that note.", message: "Could not open that note." }))} ${i18n._({ id: "Go back to the list and pick it again.", message: "Go back to the list and pick it again." })}`);
    } finally { if (mine === openCounter.current) setOpening(false); }
  }, []);

  /** Moves away from the open note; a note with unsaved changes asks first, so a tap on another note never loses typing. */
  const leaveThen = useCallback((go: () => void) => {
    const current = draftRef.current;
    if (current && current.saveState !== "saved" && current.writable) setPending(() => go); else go();
  }, []);
  const open = (id: string) => leaveThen(() => { void load(id); });
  const close = () => leaveThen(() => { openCounter.current += 1; setShowHistory(false); setShowSuggestions(false); setDraft(null); setOpening(false); setOpenError(null); });
  const openSuggestions = () => leaveThen(() => { openCounter.current += 1; setDraft(null); setOpening(false); setOpenError(null); setShowHistory(false); setShowSuggestions(true); });
  const startNew = () => leaveThen(() => {
    openCounter.current += 1; setOpening(false); setOpenError(null); setShowHistory(false); setShowSuggestions(false);
    const target: Scope = scope === "household" && canWriteHousehold ? "household" : "person";
    setScope(target);
    setDraft({ key: NEW_KEY, scope: target, title: "", body: "", hash: "", writable: true, saveState: "unsaved", conflict: false });
  });

  const edit = (patch: Partial<Pick<Draft, "title" | "body">>) => setDraft((current) => current ? { ...current, ...patch, saveState: "unsaved", error: undefined } : current);

  const save = async () => {
    const current = draftRef.current;
    if (!current || !current.writable || current.saveState === "saving") return;
    const sent = { title: current.title, body: current.body };
    setDraft({ ...current, saveState: "saving", error: undefined });
    try {
      const result = current.key === NEW_KEY
        ? await api.createNote({ ...sent, vault: current.scope })
        : await api.saveNote(current.key, { ...sent, expected_hash: current.hash });
      setDraft((now) => {
        if (!now || (now.key !== current.key)) return now;
        const unchanged = now.title === sent.title && now.body === sent.body;
        return { ...now, key: result.id, hash: result.hash, conflict: false, saveState: unchanged ? "saved" : "unsaved" };
      });
      void refreshLists();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setDraft((now) => now ? { ...now, saveState: "unsaved", conflict: true } : now);
      else setDraft((now) => now ? { ...now, saveState: "error", error: `${errorLine(error, i18n._({ id: "Could not save this note.", message: "Could not save this note." }))} ${i18n._({ id: "Press Save to try again; your text is still here.", message: "Press Save to try again; your text is still here." })}` } : now);
    }
  };

  /** The note changed elsewhere: Reload takes the new text, Keep mine keeps the typing and saves over the new version on the next Save. */
  const reload = () => { const current = draftRef.current; if (current && current.key !== NEW_KEY) void load(current.key); };
  const keepMine = async () => {
    const current = draftRef.current;
    if (!current || current.key === NEW_KEY) return;
    try {
      const fresh = await api.note(current.key);
      setDraft((now) => now ? { ...now, hash: fresh.hash, conflict: false, saveState: "unsaved" } : now);
    } catch (error) {
      setDraft((now) => now ? { ...now, saveState: "error", error: `${errorLine(error, i18n._({ id: "Could not check the newer version of this note.", message: "Could not check the newer version of this note." }))} ${i18n._({ id: "Copy your text somewhere safe, then press Reload.", message: "Copy your text somewhere safe, then press Reload." })}` } : now);
    }
  };

  const openLink = (title: string) => {
    const wanted = title.trim().toLocaleLowerCase();
    const match = everyNote.find((note) => note.title.trim().toLocaleLowerCase() === wanted);
    if (match) { setLinkProblem(null); open(match.id); }
    else setLinkProblem(i18n._({ id: "There is no note called “{title}” yet. Press New note to write it.", message: "There is no note called “{title}” yet. Press New note to write it.", values: { title } }));
  };

  if (access === undefined) return <PageSkeleton />;
  if (!allowed || forbidden) return <NotAllowed />;

  const suggestionCount = suggestions.data?.proposals.length ?? 0;
  const detailOpen = draft !== null || opening || openError !== null || showSuggestions;
  const listBody = list.isLoading || (query && found.isLoading) ? <p className="text-muted-foreground p-4 text-supporting">{i18n._({ id: "Loading your notes…", message: "Loading your notes…" })}</p>
    : list.isError || found.isError ? <EmptyState icon="alert-triangle" text={i18n._({ id: "Could not load your notes. Check that Home is running, then try again.", message: "Could not load your notes. Check that Home is running, then try again." })} actionLabel={i18n._({ id: "Try again", message: "Try again" })} onAction={() => { void list.refetch(); if (query) void found.refetch(); }} />
    : !visible.length ? <EmptyState icon="square-pen"
      text={query ? i18n._({ id: "No notes match “{query}”. Try another word, or clear the search.", message: "No notes match “{query}”. Try another word, or clear the search.", values: { query } })
        : scope === "household" && hasHousehold ? i18n._({ id: "No household notes yet. Press New note to write one the whole home can read.", message: "No household notes yet. Press New note to write one the whole home can read." })
        : i18n._({ id: "No notes yet. Press New note to write one, or ask your companion to save something for you.", message: "No notes yet. Press New note to write one, or ask your companion to save something for you." })} />
    : <List items={visible} getKey={(note) => note.id} onSelect={(note) => open(note.id)} isSelected={(note) => draft?.key === note.id} label={i18n._({ id: "Notes", message: "Notes" })}
        renderItem={(note) => <span className="flex min-w-0 flex-col py-1"><span className="truncate font-medium">{note.title}</span><span className="text-muted-foreground line-clamp-2 text-supporting">{note.snippet}</span></span>} />;

  const listPane = (
    <div className="flex min-h-0 min-w-0 flex-col gap-3 p-3">
      <div className="flex items-center gap-2">
        <Input type="search" aria-label={i18n._({ id: "Search notes", message: "Search notes" })} placeholder={i18n._({ id: "Search notes", message: "Search notes" })} value={typed} onChange={(event) => setTyped(event.target.value)} />
        <Button type="button" className="shrink-0" onClick={startNew}>{i18n._({ id: "New note", message: "New note" })}</Button>
      </div>
      {hasHousehold ? (
        <div role="group" aria-label={i18n._({ id: "Whose notes", message: "Whose notes" })} className="flex items-center gap-2">
          <Chip size="touch" selected={scope === "person"} onClick={() => setScope("person")}>{i18n._({ id: "Mine", message: "Mine" })}</Chip>
          <Chip size="touch" selected={scope === "household"} onClick={() => setScope("household")}>{i18n._({ id: "Household", message: "Household" })}</Chip>
        </div>
      ) : null}
      {suggestionCount > 0 || showSuggestions ? (
        <Button type="button" variant="secondary" onClick={openSuggestions}>
          {i18n._({ id: "Suggestions", message: "Suggestions" })}
          <Badge aria-label={i18n._({ id: "{count} waiting", message: "{count} waiting", values: { count: suggestionCount } })}>{suggestionCount}</Badge>
        </Button>
      ) : null}
      {linkProblem ? <p role="alert" className="text-supporting m-0">{linkProblem}</p> : null}
      {listBody}
    </div>
  );

  const detailPane = showSuggestions ? (
    <DetailPane title={i18n._({ id: "Suggestions", message: "Suggestions" })} subtitle={i18n._({ id: "Changes your companion suggested", message: "Changes your companion suggested" })} onClose={close} closeLabel={i18n._({ id: "Back to notes", message: "Back to notes" })}>
      <div className="p-3"><NoteSuggestions onBack={close} onOpenNote={(id) => { setShowSuggestions(false); void load(id); }} /></div>
    </DetailPane>
  ) : draft ? (
    <DetailPane title={draft.title.trim() || i18n._({ id: "Untitled note", message: "Untitled note" })} subtitle={draft.scope === "household" ? i18n._({ id: "Household note", message: "Household note" }) : i18n._({ id: "Your note", message: "Your note" })} onClose={close} closeLabel={i18n._({ id: "Back to notes", message: "Back to notes" })}>
      <div className="p-3">
        {showHistory && draft.key !== NEW_KEY ? <NoteHistory noteId={draft.key} hash={draft.hash} writable={draft.writable} onBack={() => setShowHistory(false)} onRestored={() => { setShowHistory(false); void load(draft.key); void refreshLists(); }} /> : (
          <>
            {draft.key !== NEW_KEY ? (
              <div className="mb-2 flex items-center justify-end gap-2">
                {draft.saveState !== "saved" ? <span className="text-muted-foreground text-supporting">{i18n._({ id: "Save the note to see its history.", message: "Save the note to see its history." })}</span> : null}
                <Button type="button" variant="secondary" disabled={draft.saveState !== "saved"} onClick={() => setShowHistory(true)}>{i18n._({ id: "History", message: "History" })}</Button>
              </div>
            ) : null}
            <NoteEditor title={draft.title} value={draft.body} onTitleChange={(title) => edit({ title })} onChange={(body) => edit({ body })} onSave={() => void save()}
              saveState={draft.saveState} errorMessage={draft.error} readOnly={!draft.writable} conflict={draft.conflict} onReload={reload} onKeepMine={() => void keepMine()} onOpenLink={openLink} />
            {!draft.writable ? <p className="text-muted-foreground mt-2 text-supporting">{draft.scope === "household" ? i18n._({ id: "Only an admin can change household notes. Copy the text into one of your own notes to change it.", message: "Only an admin can change household notes. Copy the text into one of your own notes to change it." }) : i18n._({ id: "This note comes from a read-only source. Copy the text into one of your own notes to change it.", message: "This note comes from a read-only source. Copy the text into one of your own notes to change it." })}</p> : null}
          </>
        )}
      </div>
    </DetailPane>
  ) : openError ? (
    <DetailPane title={i18n._({ id: "Note", message: "Note" })} onClose={close} closeLabel={i18n._({ id: "Back to notes", message: "Back to notes" })}><EmptyState icon="alert-triangle" text={openError} /></DetailPane>
  ) : opening ? (
    <DetailPane title={i18n._({ id: "Note", message: "Note" })} onClose={close} closeLabel={i18n._({ id: "Back to notes", message: "Back to notes" })}><p className="text-muted-foreground p-4 text-supporting">{i18n._({ id: "Opening the note…", message: "Opening the note…" })}</p></DetailPane>
  ) : <EmptyState icon="square-pen" text={i18n._({ id: "Pick a note on the left to read or edit it, or press New note to start one.", message: "Pick a note on the left to read or edit it, or press New note to start one." })} />;

  return (
    <Page title={i18n._({ id: "Notes", message: "Notes" })}>
      <SplitView list={listPane} detail={detailPane} detailOpen={detailOpen} listLabel={i18n._({ id: "Your notes", message: "Your notes" })} detailLabel={i18n._({ id: "Open note", message: "Open note" })} />
      {pending ? (
        <DestructiveConfirm message={i18n._({ id: "Leave without saving?", message: "Leave without saving?" })} detail={i18n._({ id: "This note has changes that are not saved. Leaving now throws them away.", message: "This note has changes that are not saved. Leaving now throws them away." })}
          confirmLabel={i18n._({ id: "Discard changes", message: "Discard changes" })} busyLabel={i18n._({ id: "Leaving…", message: "Leaving…" })} cancelLabel={i18n._({ id: "Keep editing", message: "Keep editing" })}
          onConfirm={() => { const go = pending; setPending(null); go(); }} onCancel={() => setPending(null)} />
      ) : null}
    </Page>
  );
}
