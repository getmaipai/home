import { i18n } from "@lingui/core";
import { useContext, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Section } from "@maipai/ui/src/primitives/Section";
import { CompanionCard as CompanionCardElement } from "@maipai/ui/src/elements/companion-card";
import { CompanionProfileHeader } from "@maipai/ui/src/elements/companion-profile-header";
import { CharacterHero } from "@maipai/ui/src/elements/character-hero";
import { Avatar, AvatarImage } from "@maipai/ui/src/elements/ui/avatar";
import { Avatar as SeededAvatar } from "@maipai/ui/src/primitives/Avatar";
import { Badge } from "@maipai/ui/src/elements/ui/badge";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Button } from "@maipai/ui/src/ui/button";
import { Select } from "@maipai/ui/src/primitives/Select";
import { companionVoiceKey } from "@/lib/companionVoice";
import { api, ApiError, type SynthCreditItem, type CompanionActivity, type CompanionCard, type CompanionDetail, type CompanionList } from "@/lib/api";
import { playableVoices, previewIdFor, voiceChoices } from "@/lib/voice/voiceBrowserRows";
import { voicePreviewPlayer, type VoicePreviewState } from "@/lib/voice/voicePreviewPlayer";
import { useTabItem } from "@/shell/tabIdentity";
import { CompanionShellViewer } from "@/lib/companionShells";
import { CompanionAudienceDialog } from "@/shell/pages/CompanionAudienceDialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@maipai/ui/src/ui/tabs";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { Chip } from "@maipai/ui/src/primitives/Chip";
import { getIcon } from "@maipai/ui/src/icons";
import { formatRelative } from "@/lib/time";
import { Status } from "@maipai/ui/src/ui/status";
import { Input } from "@maipai/ui/src/ui/input";
import { useCompanionStills } from "@/apps/chat/useCompanionAvatar";
import { useIncognitoContext } from "@/shell/incognitoContext";
import { CompanionWorkAvatar, markCompanionWorkSeen } from "@/shell/companionWork";
import { ActivityFeed, type ActivityFeedGroup } from "@maipai/ui/src/elements/activity-feed";
import { TaskBrowser } from "@maipai/ui/src/elements/task-browser";
import { Card } from "@maipai/ui/src/primitives/Card";
import { errorLine } from "@/lib/hubReachability";
import { settingText } from "@/lib/settingCopy";
import { formatDate, formatList } from "@/lib/format";
import { MediaHostContext } from "@maipai/ui/src/schema/mediaHost";
import { MediaShelf } from "@maipai/ui/src/primitives/MediaShelf";
import { SafeImage } from "@maipai/ui/src/primitives/SafeImage";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";

const listKey = ["companions"] as const;
const ROBOT_SETTINGS = "/settings/devices/robots";
const MoreIcon = getIcon("more-horizontal");
const ChatIcon = getIcon("message-circle");
const ChevronIcon = getIcon("chevron-right");

async function openCompanionChat(card: CompanionCard, navigate: ReturnType<typeof useNavigate>, onError: (message: string) => void) {
  try {
    const chats = await api.conversationList();
    const latest = chats.filter((chat) => chat.companion_id === card.id)
      .sort((a, b) => new Date(b.last_turn_at ?? b.created_at).getTime() - new Date(a.last_turn_at ?? a.created_at).getTime())[0];
    if (latest) navigate(`/chat?conversation=${encodeURIComponent(latest.id)}`);
    else {
      const conversation = await api.createConversation(undefined, undefined, undefined, card.id);
      navigate(`/chat?conversation=${encodeURIComponent(conversation.id)}`);
    }
  } catch (error) {
    onError(errorLine(error, i18n._({ id: "Could not open a chat. Check your connection and try again.", message: "Could not open a chat. Check your connection and try again." })));
  }
}

type MenuActions = { onDelete: (card: CompanionCard) => void; onRemove?: (card: CompanionCard) => void; onSetDefault: (card: CompanionCard) => void; onEdit?: (card: CompanionCard) => void; onCopy?: (card: CompanionCard) => void; onStatus?: (card: CompanionCard, next: "draft" | "ready") => void; onAudience?: (card: CompanionCard) => void; onMakeMine?: (card: CompanionCard) => void; onFresh?: (card: CompanionCard) => void };

function companionMenu({ card, discover = false, onDelete, onRemove, onSetDefault, onEdit, onCopy, onStatus, onAudience, onMakeMine, onFresh }: MenuActions & { card: CompanionCard; discover?: boolean }) {
  const isLink = !!card.synth?.is_link;
  const own = card.can_edit && card.is_household && !isLink;
  const editable = card.can_edit && card.is_household;
  const baseSynth = !!card.synth && !isLink;
  const linkedCompanion = isLink;
  const actions = <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button type="button" variant="ghost" size="icon" aria-label={i18n._({ id: "Synth actions", message: "Synth actions" })} onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}><MoreIcon aria-hidden="true" /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      {editable && onEdit ? <DropdownMenuItem onSelect={() => onEdit(card)}>{i18n._({ id: "Edit", message: "Edit" })}</DropdownMenuItem> : null}
      {baseSynth && onMakeMine ? <DropdownMenuItem onSelect={() => onMakeMine(card)}>{i18n._({ id: "Make this my companion", message: "Make this my companion" })}</DropdownMenuItem> : <DropdownMenuItem disabled={card.is_default} onSelect={() => onSetDefault(card)}>{i18n._({ id: "Make this my companion", message: "Make this my companion" })}</DropdownMenuItem>}
            {linkedCompanion && onFresh ? <DropdownMenuItem onSelect={() => onFresh(card)}>{i18n._({ id: "Reset to the synth", message: "Reset to the synth" })}</DropdownMenuItem> : null}
      {card.can_copy && onCopy && !isLink ? <DropdownMenuItem onSelect={() => onCopy(card)}>{i18n._({ id: "Make a copy", message: "Make a copy" })}</DropdownMenuItem> : null}
      {own && onStatus && card.status === "draft" ? <DropdownMenuItem onSelect={() => onStatus(card, "ready")}>{i18n._({ id: "Mark ready", message: "Mark ready" })}</DropdownMenuItem> : null}
      {own && onStatus && card.status === "ready" ? <DropdownMenuItem onSelect={() => onStatus(card, "draft")}>{i18n._({ id: "Back to draft", message: "Back to draft" })}</DropdownMenuItem> : null}
      {own && onAudience ? <DropdownMenuItem onSelect={() => onAudience(card)}>{i18n._({ id: "Audience", message: "Audience" })}</DropdownMenuItem> : null}
      {!discover && onRemove ? <DropdownMenuItem disabled={!isLink && card.is_default} onSelect={() => onRemove(card)}>{isLink ? i18n._({ id: "Remove my companion", message: "Remove my companion" }) : i18n._({ id: "Remove from Yours", message: "Remove from Yours" })}</DropdownMenuItem> : null}
      {own ? <DropdownMenuItem variant="destructive" onSelect={() => onDelete(card)}>{i18n._({ id: "Delete", message: "Delete" })}</DropdownMenuItem> : null}
    </DropdownMenuContent>
  </DropdownMenu>;
  return actions;
}

function companionCardMeta(card: CompanionCard, incognito = false) {
  const synth = card.synth;
  const lines = synth ? [
    ...(card.is_default && !incognito ? [i18n._({ id: "Your companion", message: "Your companion" })] : []),
    ...(synth.based_on.kind !== "none" && synth.based_on.name ? [i18n._({ id: "Based on {name}", message: "Based on {name}", values: { name: synth.based_on.name } })] : []),
    ...(synth.yours && synth.forked_from ? [i18n._({ id: "Yours, from {name}", message: "Yours, from {name}", values: { name: synth.forked_from_name ?? synth.forked_from } })] : []),
    ...(synth.shows.length ? [i18n._({ id: "On {titles}", message: "On {titles}", values: { titles: synth.shows.slice(0, 2).map((show) => show.title).join(", ") } })] : []),
  ] : [];
  const activity = incognito ? null
    : (card.working_count ?? 0) + (card.waiting_count ?? 0) > 0
      ? <Status status={(card.waiting_count ?? 0) > 0 ? "degraded" : "online"}>{i18n._({ id: "{working} working · {waiting} waiting on you", message: "{working} working · {waiting} waiting on you", values: { working: card.working_count ?? 0, waiting: card.waiting_count ?? 0 } })}</Status>
      : formatRelative(card.latest_activity_at)
        ? i18n._({ id: "Last active {when} · {chats, plural, one {# chat} other {# chats}}", message: "Last active {when} · {chats, plural, one {# chat} other {# chats}}", values: { when: formatRelative(card.latest_activity_at), chats: card.chat_count ?? card.chats } })
        : i18n._({ id: "No chats yet", message: "No chats yet" });
  return <>{lines.map((line, index) => <span key={`${index}-${line}`}>{line}</span>)}{activity}</>;
}

/** /companions: the synths this person may use, as a card grid. */
function CompanionsDirectory() {
  useTabItem(i18n._({ id: "Synths", message: "Synths" }));
  const { on: incognito } = useIncognitoContext();
  const navigate = useNavigate();
  const query = useQuery<CompanionList>({ queryKey: listKey, queryFn: api.companions, retry: false });
  const [tab, setTab] = useState<string | null>(null);
  const [discoverFilter, setDiscoverFilter] = useState("All");
  const [search, setSearch] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CompanionCard | null>(null);
  const [audienceTarget, setAudienceTarget] = useState<CompanionCard | null>(null);
  const viewer = useContext(CompanionShellViewer);
  const admin = viewer?.role === "owner" || viewer?.role === "admin";
  const queryClient = useQueryClient();
  const companionStills = useCompanionStills([...(query.data?.companions ?? []), ...(query.data?.discover ?? [])].map(({ id }) => id));
  const saveDefault = useMutation({ mutationFn: (id: string) => api.setDefaultCompanion(id), onSuccess: () => { void queryClient.invalidateQueries({ queryKey: listKey }); }, onError: (error) => setActionError(errorLine(error, i18n._({ id: "Could not make this your companion. Check your connection and try again.", message: "Could not make this your companion. Check your connection and try again." }))) });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteCompanion(id), onSuccess: () => { setDeleteTarget(null); void queryClient.invalidateQueries({ queryKey: listKey }); }, onError: (error) => setActionError(errorLine(error, i18n._({ id: "Could not delete this synth. Check your connection and try again.", message: "Could not delete this synth. Check your connection and try again." }))) });
  const addToYours = useMutation({ mutationFn: (id: string) => api.addCompanion(id), onSuccess: () => { setActionError(null); void queryClient.invalidateQueries({ queryKey: listKey }); }, onError: (error) => setActionError(errorLine(error, i18n._({ id: "Could not add this synth. Check your connection and try again.", message: "Could not add this synth. Check your connection and try again." }))) });
  const removeFromYours = useMutation({ mutationFn: (id: string) => api.removeCompanion(id), onSuccess: () => { setActionError(null); void queryClient.invalidateQueries({ queryKey: listKey }); }, onError: (error) => setActionError(errorLine(error, i18n._({ id: "Could not remove this synth. Check your connection and try again.", message: "Could not remove this synth. Check your connection and try again." }))) });
  const makeSynthMine = async (card: CompanionCard) => { try { const link = await api.chooseCompanion(card.id); await api.setDefaultCompanion(link.id); setActionError(null); void queryClient.invalidateQueries({ queryKey: listKey }); } catch (error) { setActionError(errorLine(error, i18n._({ id: "Could not make this your companion. Try again from the Synths list.", message: "Could not make this your companion. Try again from the Synths list." }))); } };
  const startFreshSynth = async (card: CompanionCard) => { try { await api.resetCompanionOverrides(card.id); setActionError(null); void queryClient.invalidateQueries({ queryKey: listKey }); } catch (error) { setActionError(errorLine(error, i18n._({ id: "Could not reset your companion to the synth. Try again.", message: "Could not reset your companion to the synth. Try again." }))); } };
  const removeMine = async (card: CompanionCard) => { try { await api.removeMyCompanion(card.id); setActionError(null); void queryClient.invalidateQueries({ queryKey: listKey }); } catch (error) { setActionError(errorLine(error, i18n._({ id: "Could not remove your companion. Try again.", message: "Could not remove your companion. Try again." }))); } };
  // Edit opens the flow on a short choice: change look, animate, or personality.
  const editPath = (id: string) => `/companions/${encodeURIComponent(id)}/create`;
  const copy = useMutation({ mutationFn: (id: string) => api.copyCompanion(id), onSuccess: (result) => { setActionError(null); void queryClient.invalidateQueries({ queryKey: listKey }); navigate(`/companions/${encodeURIComponent(result.id)}/create`); }, onError: (error) => setActionError(errorLine(error, i18n._({ id: "Could not make a copy. Check your connection and try again.", message: "Could not make a copy. Check your connection and try again." }))) });
  const setStatus = useMutation({ mutationFn: (input: { id: string; next: "draft" | "ready" }) => api.setCompanionStatus(input.id, input.next), onSuccess: () => { setActionError(null); void queryClient.invalidateQueries({ queryKey: listKey }); }, onError: (error) => setActionError(errorLine(error, i18n._({ id: "Could not change this synth's status. Check your connection and try again.", message: "Could not change this synth's status. Check your connection and try again." }))) });
  const menuActions: MenuActions = { onDelete: setDeleteTarget, onSetDefault: (item) => saveDefault.mutate(item.id), onEdit: (item) => navigate(editPath(item.id)), onCopy: (item) => copy.mutate(item.id), onStatus: (item, next) => setStatus.mutate({ id: item.id, next }), onMakeMine: (item) => { void makeSynthMine(item); }, onFresh: (item) => { void startFreshSynth(item); }, ...(admin ? { onAudience: setAudienceTarget } : {}) };
  return (
    <>
      {actionError ? <Alert variant="destructive"><AlertDescription>{actionError}</AlertDescription></Alert> : null}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm text-muted-foreground">{i18n._({ id: "Meet the synths in your home. Chat with one, or pick yours.", message: "Meet the synths in your home. Chat with one, or pick yours." })}</p>
        </div>
        {query.data?.can_create ? <Link to="/companions/create"><Button>{i18n._({ id: "New synth", message: "New synth" })}</Button></Link> : null}
      </div>
      <AsyncState
        data={query.isError ? null : query.data}
        error={query.isError}
        isFetching={query.isFetching}
        onRetry={() => query.refetch()}
        errorMessage={errorLine(query.error, i18n._({ id: "Could not load the synths. Check your connection and try again.", message: "Could not load the synths. Check your connection and try again." }))}
        loadingLabel={i18n._({ id: "Loading synths", message: "Loading synths" })}
      >
        {(data: CompanionList) => (
          <>
            {!data.allowed ? (
              <EmptyState icon="user" text={NOT_AVAILABLE_HERE()} />
            ) : data.companions.length === 0 ? (
              <EmptyState icon="user" text={i18n._({ id: "No synths are installed yet.", message: "No synths are installed yet." })} />
            ) : (
              <Tabs value={tab ?? (data.companions.some((card) => card.synth?.is_link) ? "Mine" : "Yours")} onValueChange={setTab}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <TabsList>
                    <TabsTrigger value="Mine">{i18n._({ id: "My companions", message: "My companions" })}</TabsTrigger>
                    <TabsTrigger value="Yours">{i18n._({ id: "Synths", message: "Synths" })}</TabsTrigger>
                    {data.can_discover ? <TabsTrigger value="Discover">{i18n._({ id: "Discover", message: "Discover" })}</TabsTrigger> : null}
                  </TabsList>
                  <div className="w-full sm:w-72"><Input aria-label={i18n._({ id: "Search synths", message: "Search synths" })} type="search" placeholder={i18n._({ id: "Search synths", message: "Search synths" })} value={search} onChange={(event) => setSearch(event.target.value)} /></div>
                </div>
                <TabsContent value="Mine">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {data.companions.filter((card) => !!card.synth?.is_link).filter((card) => `${card.name} ${card.tagline}`.toLowerCase().includes(search.trim().toLowerCase())).map((card) => { const imageUrl = card.portrait ? api.companionPortrait(card.portrait) : companionStills[card.id]; return <CompanionCardElement key={card.id} name={card.name} line={card.tagline} media={<CompanionWorkAvatar companionId={card.id}>{imageUrl ? <Avatar size="lg"><AvatarImage src={imageUrl} alt={card.name} /></Avatar> : <SeededAvatar name={card.name} seed={card.id} />}</CompanionWorkAvatar>} status={card.is_default && !incognito ? i18n._({ id: "Your companion", message: "Your companion" }) : card.status === "ready" ? null : card.status === "draft" ? i18n._({ id: "Draft · needs a portrait", message: "Draft · needs a portrait" }) : card.status} menu={companionMenu({ ...menuActions, card, onRemove: (item) => { void removeMine(item); } })} meta={companionCardMeta(card, incognito)} actions={<><Button type="button" onClick={() => void openCompanionChat(card, navigate, setActionError)}><ChatIcon aria-hidden />{(card.chat_count ?? card.chats) > 0 ? i18n._({ id: "Continue", message: "Continue" }) : i18n._({ id: "Chat", message: "Chat" })}</Button><Button type="button" variant="outline" size="icon" aria-label={i18n._({ id: "View page", message: "View page" })} onClick={() => navigate(`/companions/${encodeURIComponent(card.id)}`)}><ChevronIcon aria-hidden /></Button></>} />; })}
                  </div>
                  {!data.companions.some((card) => card.synth?.is_link) ? <p className="text-body text-muted-foreground">{i18n._({ id: "Choose a synth as your companion and it shows up here. It is yours to customize, and it keeps its own memories.", message: "Choose a synth as your companion and it shows up here. It is yours to customize, and it keeps its own memories." })}</p> : null}
                </TabsContent>
                <TabsContent value="Yours">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {data.companions.filter((card) => !card.synth?.is_link).filter((card) => `${card.name} ${card.tagline}`.toLowerCase().includes(search.trim().toLowerCase())).map((card) => { const imageUrl = card.portrait ? api.companionPortrait(card.portrait) : companionStills[card.id]; return <CompanionCardElement key={card.id} name={card.name} line={card.tagline} media={<CompanionWorkAvatar companionId={card.id}>{imageUrl ? <Avatar size="lg"><AvatarImage src={imageUrl} alt={card.name} /></Avatar> : <SeededAvatar name={card.name} seed={card.id} />}</CompanionWorkAvatar>} status={card.is_default && !incognito ? i18n._({ id: "Your companion", message: "Your companion" }) : card.status === "ready" ? null : card.status === "draft" ? i18n._({ id: "Draft · needs a portrait", message: "Draft · needs a portrait" }) : card.status} menu={companionMenu({ ...menuActions, card, onRemove: (item) => removeFromYours.mutate(item.id) })} meta={companionCardMeta(card, incognito)} actions={<><Button type="button" onClick={() => void openCompanionChat(card, navigate, setActionError)}><ChatIcon aria-hidden />{(card.chat_count ?? card.chats) > 0 ? i18n._({ id: "Continue", message: "Continue" }) : i18n._({ id: "Chat", message: "Chat" })}</Button><Button type="button" variant="outline" size="icon" aria-label={i18n._({ id: "View page", message: "View page" })} onClick={() => navigate(`/companions/${encodeURIComponent(card.id)}`)}><ChevronIcon aria-hidden /></Button></>} />; })}
                  </div>
                </TabsContent>
                {data.can_discover ? <TabsContent value="Discover">
                  <div className="flex flex-wrap gap-2">
                    {([["All", i18n._({ id: "All", message: "All" })], ["Chat", i18n._({ id: "Chat", message: "Chat" })], ["Research", i18n._({ id: "Research", message: "Research" })], ["Shopping", i18n._({ id: "Shopping", message: "Shopping" })], ["Stories", i18n._({ id: "Stories", message: "Stories" })], ["Kids", i18n._({ id: "Kids", message: "Kids" })]] as const).map(([item, label]) =>
                      <Chip key={item} selected={discoverFilter === item} onClick={() => setDiscoverFilter(item)}>{label}</Chip>)}
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {data.discover.filter((card) => `${card.name} ${card.tagline}`.toLowerCase().includes(search.trim().toLowerCase())).filter((card) => discoverFilter === "All" || card.tagline.toLowerCase().includes(discoverFilter.toLowerCase())).map((card) => { const imageUrl = card.portrait ? api.companionPortrait(card.portrait) : companionStills[card.id]; return <CompanionCardElement key={card.id} name={card.name} line={card.tagline} media={imageUrl ? <Avatar size="lg"><AvatarImage src={imageUrl} alt={card.name} /></Avatar> : <SeededAvatar name={card.name} seed={card.id} />} status={card.is_default && !incognito ? i18n._({ id: "Your companion", message: "Your companion" }) : card.status === "ready" ? null : card.status === "draft" ? i18n._({ id: "Draft · needs a portrait", message: "Draft · needs a portrait" }) : card.status} menu={companionMenu({ ...menuActions, card, discover: true, onDelete: setDeleteTarget, onSetDefault: (item) => saveDefault.mutate(item.id), ...(card.can_copy ? { onCopy: menuActions.onCopy! } : {}) })} meta={companionCardMeta(card, incognito)} actions={<Button disabled={addToYours.isPending} onClick={() => addToYours.mutate(card.id)}>{i18n._({ id: "Add", message: "Add" })}</Button>} />; })}
                  </div>
                  <p className="mt-4 text-sm text-muted-foreground">{i18n._({ id: "More synths from the catalog are coming soon.", message: "More synths from the catalog are coming soon." })}</p>
                </TabsContent> : null}
              </Tabs>
            )}
            {audienceTarget ? <CompanionAudienceDialog companionId={audienceTarget.id} name={audienceTarget.name} onClose={() => setAudienceTarget(null)} /> : null}
            <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
              <AlertDialogContent onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                <AlertDialogHeader><AlertDialogTitle>{i18n._({ id: "Delete {name}?", message: "Delete {name}?", values: { name: deleteTarget?.name } })}</AlertDialogTitle><AlertDialogDescription>{i18n._({ id: "This removes it for the whole home.", message: "This removes it for the whole home." })}</AlertDialogDescription></AlertDialogHeader>
                <AlertDialogFooter><AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel><AlertDialogAction disabled={remove.isPending} onClick={() => { if (deleteTarget) remove.mutate(deleteTarget.id); }}>{i18n._({ id: "Delete", message: "Delete" })}</AlertDialogAction></AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </AsyncState>
    </>
  );
}

export function CompanionsPage() {
  return <CompanionsDirectory />;
}

/** /companions/:id: one synth in full, a voice preview, and the companion assignment. */
export function CompanionDetailPage() {
  const { id = "" } = useParams();
  const query = useQuery<CompanionDetail>({ queryKey: [...listKey, id], queryFn: () => api.companion(id), retry: false });
  useTabItem(query.data?.name ?? i18n._({ id: "Synth", message: "Synth" }));
  return (
    <div className="flex flex-col gap-6" data-testid="companion-detail">
      <AsyncState
        data={query.isError ? null : query.data}
        error={query.isError}
        isFetching={query.isFetching}
        onRetry={() => query.refetch()}
        errorMessage={query.error instanceof ApiError && query.error.status === 404 ? i18n._({ id: "That synth is not on your list. Go back and pick one from the gallery.", message: "That synth is not on your list. Go back and pick one from the gallery." }) : i18n._({ id: "Could not load this synth. Check your connection and try again.", message: "Could not load this synth. Check your connection and try again." })}
        loadingLabel={i18n._({ id: "Loading synth", message: "Loading synth" })}
      >
        {(companion: CompanionDetail) => <DetailBody companion={companion} />}
      </AsyncState>
    </div>
  );
}

function DetailBody({ companion }: { companion: CompanionDetail }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const copy = useMutation({ mutationFn: () => api.copyCompanion(companion.id), onSuccess: (result) => {
    void queryClient.invalidateQueries({ queryKey: listKey });
    navigate(`/companions/${encodeURIComponent(result.id)}/create`);
  } });
  const save = useMutation({ mutationFn: () => api.setDefaultCompanion(companion.id), onSuccess: () => {
    void queryClient.invalidateQueries({ queryKey: listKey });
  } });
  return <DetailSetup companion={companion} saved={save.isSuccess || companion.is_default} copy={copy} save={save} />;
}

function DetailSetup({ companion, saved, copy, save }: { companion: CompanionDetail; saved: boolean; copy: UseMutationResult<unknown, Error, void>; save: UseMutationResult<unknown, Error, void> }) {
  const navigate = useNavigate();
  const stills = useCompanionStills([companion.id]);
  const [chatError, setChatError] = useState<string | null>(null);
  const [startingChat, setStartingChat] = useState(false);
  const startChat = () => {
    setStartingChat(true);
    setChatError(null);
    void openCompanionChat(companion, navigate, setChatError).finally(() => setStartingChat(false));
  };
  return (
    <>
      <CharacterHero name={companion.name} seed={companion.id} showName={false} media={<CompanionWorkAvatar companionId={companion.id}>{companion.portrait || stills[companion.id] ? <img src={companion.portrait ? api.companionPortrait(companion.portrait) : stills[companion.id]} alt={companion.name} className="size-28 rounded-full object-cover" /> : <SeededAvatar name={companion.name} seed={companion.id} size="profile" />}</CompanionWorkAvatar>} />
      <CompanionProfileHeader name={companion.name} eyebrow={i18n._({ id: "Synth", message: "Synth" })} line={companion.tagline} back={<Link to="/companions" className="text-sm underline">{i18n._({ id: "All synths", message: "All synths" })}</Link>} chips={<><Badge variant="secondary">{companion.who_can_use}</Badge>{saved ? <Badge>{i18n._({ id: "Your companion", message: "Your companion" })}</Badge> : null}<Badge variant="outline">{companion.status === "ready" ? i18n._({ id: "Ready", message: "Ready" }) : companion.status === "draft" ? i18n._({ id: "Draft · needs a portrait", message: "Draft · needs a portrait" }) : companion.status}</Badge></>} actions={<>

              <Button type="button" disabled={startingChat} onClick={startChat}>{startingChat ? i18n._({ id: "Starting chat…", message: "Starting chat…" }) : i18n._({ id: "Chat with {name}", message: "Chat with {name}", values: { name: companion.name } })}</Button>
          {companion.can_copy ? <Button type="button" variant="outline" disabled={copy.isPending} onClick={() => copy.mutate()}>{i18n._({ id: "Customize a copy", message: "Customize a copy" })}</Button> : null}
          {companion.can_edit ? <Link to={`/companions/${encodeURIComponent(companion.id)}/create`}><Button type="button" variant="outline">{i18n._({ id: "Edit", message: "Edit" })}</Button></Link> : null}
      </>} />
      {save.isError ? <Alert variant="destructive"><AlertDescription>{errorLine(save.error, i18n._({ id: "Could not save this. Check your connection and try again.", message: "Could not save this. Check your connection and try again." }))}</AlertDescription></Alert> : null}
      {chatError ? <Alert variant="destructive"><AlertDescription>{chatError}</AlertDescription></Alert> : null}
      {copy.isError ? <Alert variant="destructive"><AlertDescription>{errorLine(copy.error, i18n._({ id: "Could not reach Home. Check your connection and try again.", message: "Could not reach Home. Check your connection and try again." }))}</AlertDescription></Alert> : null}
      {companion.synth?.based_on.kind !== "none" && companion.synth?.based_on.name ? <p>{i18n._({ id: "Based on {name}", message: "Based on {name}", values: { name: companion.synth.based_on.name } })}</p> : null}
      <ProfileTabs companion={companion} stills={stills} />
    </>
  );
}

const CREDIT_KIND_LABELS: Record<SynthCreditItem["kind"], () => string> = {
  picture: () => i18n._({ id: "Picture", message: "Picture" }), video: () => i18n._({ id: "Video", message: "Video" }), film: () => i18n._({ id: "Film", message: "Film" }),
  reel: () => i18n._({ id: "Reel", message: "Reel" }), song: () => i18n._({ id: "Song", message: "Song" }), sound: () => i18n._({ id: "Sound", message: "Sound" }), show: () => i18n._({ id: "Show", message: "Show" }),
};
const creditKindLabel = (kind: SynthCreditItem["kind"]) => CREDIT_KIND_LABELS[kind]();
/** The one filmography: what the stored cast link lists, plus a film found only through its production (made before the store), newest first. */
function filmographyOf(credits: { credits?: SynthCreditItem[]; films?: Array<{ production_id: string; title: string; part: string; file_id: string; made_at: string }> } | undefined): SynthCreditItem[] {
  if (!credits) return [];
  const old = (credits.films ?? []).map((film): SynthCreditItem => ({ creation_id: film.production_id, kind: "film", file_id: film.file_id, thumb_file_id: film.file_id, title: film.title, role: film.part, made_at: film.made_at, production_id: film.production_id }));
  return [...(credits.credits ?? []), ...old].sort((a, b) => b.made_at.localeCompare(a.made_at));
}

function ProfileTabs({ companion, stills }: { companion: CompanionDetail; stills: Record<string, string | undefined> }) {
  const [params, setParams] = useSearchParams();
  const mediaHost = useContext(MediaHostContext);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const creditsQuery = useQuery({ queryKey: ["synth-credits", companion.id], queryFn: () => api.synthCredits(companion.id), enabled: !!companion.synth, retry: false });
  const filmography = filmographyOf(creditsQuery.data);
  const lifeQuery = useQuery({ queryKey: ["synth-life", companion.id], queryFn: () => api.synthLife(companion.id), enabled: !!companion.synth, retry: false });
  const [lifeText, setLifeText] = useState("");
  const [lifeDate, setLifeDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [lifeError, setLifeError] = useState<string | null>(null);
  const mayEditLife = !!companion.synth && (companion.synth.yours || companion.can_edit);
  const addLife = useMutation({ mutationFn: () => api.addSynthLife(companion.id, { text: lifeText.trim(), date: lifeDate }), onSuccess: () => { setLifeText(""); setLifeError(null); void queryClient.invalidateQueries({ queryKey: ["synth-life", companion.id] }); }, onError: (error) => setLifeError(errorLine(error, i18n._({ id: "Could not add this life beat. Check your connection and try again.", message: "Could not add this life beat. Check your connection and try again." }))) });
  const forgetLife = useMutation({ mutationFn: (recordId: string) => api.forgetSynthLife(companion.id, recordId), onSuccess: () => { setLifeError(null); void queryClient.invalidateQueries({ queryKey: ["synth-life", companion.id] }); }, onError: (error) => setLifeError(errorLine(error, i18n._({ id: "Could not forget this life beat. Check your connection and try again.", message: "Could not forget this life beat. Check your connection and try again." }))) });
  const tab = params.get("tab") === "tasks" ? "Tasks" : params.get("tab") === "about" ? "About" : "Activity";
  const selectTab = (value: string) => {
    const next = new URLSearchParams(params);
    if (value === "Activity") { next.delete("tab"); next.delete("task"); }
    else if (value === "Tasks") next.set("tab", "tasks");
    else { next.set("tab", "about"); next.delete("task"); }
    setParams(next, { replace: false });
  };
  const { on: incognito } = useIncognitoContext();
  const activityQuery = useQuery<CompanionActivity>({ queryKey: ["companion-activity", companion.id], queryFn: () => api.companionActivity(companion.id), retry: false, enabled: !incognito });
  useEffect(() => { if (tab === "Tasks" && activityQuery.isSuccess) markCompanionWorkSeen(companion.id); }, [tab, activityQuery.isSuccess, activityQuery.dataUpdatedAt, companion.id]);
  const rows = activityQuery.data?.activity ?? [];
  const tasks = rows.filter((row) => row.kind !== "chat");
  const active = params.get("task");
  const selected = tasks.find((row) => row.id === active) ?? null;
  const taskTab = params.get("taskTab") ?? "needs";
  const setTaskTab = (value: string) => { const next = new URLSearchParams(params); next.set("tab", "tasks"); next.set("taskTab", value); next.delete("task"); setParams(next); };
  const chooseTask = (id: string) => { const next = new URLSearchParams(params); next.set("tab", "tasks"); next.set("task", id); setParams(next); };
  const selectAndOpenTasks = (row: typeof rows[number]) => { const next = new URLSearchParams(params); next.set("tab", "tasks"); next.set("task", row.id); setParams(next); };
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayLabel = (iso: string) => {
    const date = new Date(iso); const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    if (start === today) return i18n._({ id: "Today", message: "Today" });
    if (start === today - 86400000) return i18n._({ id: "Yesterday", message: "Yesterday" });
    return formatDate(date, { weekday: "long", month: "long", day: "numeric" });
  };
  const stateLine = (row: typeof rows[number]) => row.kind === "chat" ? i18n._({ id: "Conversation", message: "Conversation" }) : row.needs_you ? row.waiting_reason || i18n._({ id: "Waiting for you", message: "Waiting for you" }) : row.state === "running" || row.state === "queued" ? i18n._({ id: "Working", message: "Working" }) : row.state === "done" ? i18n._({ id: "Finished", message: "Finished" }) : row.state === "failed" ? i18n._({ id: "Stopped", message: "Stopped" }) : row.state;
  const tone = (row: typeof rows[number]) => row.needs_you ? "needs_you" as const : row.state === "running" || row.state === "queued" ? "working" as const : row.state === "done" ? "done" as const : "plain" as const;
  const sorted = [...rows].sort((a, b) => Number(Boolean(b.needs_you)) - Number(Boolean(a.needs_you)) || new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
  const grouped = sorted.reduce<ActivityFeedGroup[]>((groups, row) => {
    const label = dayLabel(row.created_at); let group = groups.find((candidate) => candidate.label === label);
    if (!group) { group = { id: label, label, items: [] }; groups.push(group); }
    group.items.push({ id: row.id, title: row.title, line: stateLine(row), meta: `${formatRelative(row.updated_at)} · ${row.kind === "chat" ? i18n._({ id: "Conversation", message: "Conversation" }) : i18n._({ id: "Task", message: "Task" })}`, tone: tone(row), action: row.kind === "chat" ? <Link to={`/chat?conversation=${encodeURIComponent(row.conversation_id ?? "")}`}><Button variant="link" size="sm">{i18n._({ id: "Open chat", message: "Open chat" })}</Button></Link> : <Button variant="link" size="sm" onClick={() => selectAndOpenTasks(row)}>{row.needs_you ? i18n._({ id: "Review", message: "Review" }) : i18n._({ id: "View", message: "View" })}</Button> });
    return groups;
  }, []);
  const needs = tasks.filter((row) => row.needs_you);
  const running = tasks.filter((row) => !row.needs_you && (row.state === "running" || row.state === "queued"));
  const completed = tasks.filter((row) => ["done", "failed", "cancelled"].includes(row.state));
  const visible = taskTab === "running" ? running : taskTab === "completed" ? completed : needs;
  const current = needs[0] ?? running[0];
  const taskStatus = selected ? selected.needs_you && selected.waiting_reason ? i18n._({ id: "Needs your choice", message: "Needs your choice" }) : selected.state : "";
  const progressItems = selected ? [i18n._({ id: "Understood the request", message: "Understood the request" }), ...(selected.needs_you ? [i18n._({ id: "Waiting for your choice", message: "Waiting for your choice" })] : selected.state === "running" || selected.state === "queued" ? [i18n._({ id: "Working", message: "Working" })] : selected.state === "done" ? [i18n._({ id: "Finished", message: "Finished" })] : selected.state === "failed" ? [i18n._({ id: "Stopped", message: "Stopped" })] : [])] : [];
  return <>
      <Tabs value={tab} onValueChange={selectTab}>
        <TabsList><TabsTrigger value="Activity">{i18n._({ id: "Activity", message: "Activity" })}</TabsTrigger><TabsTrigger value="About">{i18n._({ id: "About", message: "About" })}</TabsTrigger><TabsTrigger value="Tasks">{i18n._({ id: "Tasks", message: "Tasks" })}{(companion.task_count ?? 0) > 0 ? <Badge variant="secondary">{companion.task_count}</Badge> : null}</TabsTrigger></TabsList>
        {tab === "Activity" ? <div>
          {activityQuery.isError ? <p>{i18n._({ id: "Could not load activity. Check your connection and try again.", message: "Could not load activity. Check your connection and try again." })}</p> : activityQuery.isLoading ? <p>{i18n._({ id: "Loading activity…", message: "Loading activity…" })}</p> : <ActivityFeed label={i18n._({ id: "Activity", message: "Activity" })} groups={grouped} empty={i18n._({ id: "No activity for {name} yet.", message: "No activity for {name} yet.", values: { name: companion.name } })} aside={current ? <Card label={i18n._({ id: "Current work", message: "Current work" })} far={false}><div className="flex flex-col gap-2 p-4"><h2 className="font-semibold">{i18n._({ id: "Current work", message: "Current work" })}</h2><p className="font-medium">{current.title}</p><p className="text-sm text-muted-foreground">{needs.length ? current.waiting_reason ? i18n._({ id: "Needs your choice", message: "Needs your choice" }) : i18n._({ id: "Needs you", message: "Needs you" }) : i18n._({ id: "Working", message: "Working" })}</p><Button onClick={() => selectAndOpenTasks(current)}>{i18n._({ id: "Review task", message: "Review task" })}</Button></div></Card> : undefined} />}
        </div> : null}
        {tab === "Tasks" ? <div>
          {activityQuery.isError ? <p>{i18n._({ id: "Could not load tasks. Check your connection and try again.", message: "Could not load tasks. Check your connection and try again." })}</p> : activityQuery.isLoading ? <p>{i18n._({ id: "Loading tasks…", message: "Loading tasks…" })}</p> : <TaskBrowser label={i18n._({ id: "Tasks", message: "Tasks" })} tabs={[{ id: "needs", label: i18n._({ id: "Needs you", message: "Needs you" }), count: needs.length }, { id: "running", label: i18n._({ id: "Running", message: "Running" }), count: running.length }, { id: "completed", label: i18n._({ id: "Completed", message: "Completed" }), count: completed.length }]} activeTab={taskTab} onTabChange={setTaskTab} items={visible.map((row) => ({ id: row.id, title: row.title, line: stateLine(row), meta: formatRelative(row.updated_at), badge: row.needs_you ? <Badge>{i18n._({ id: "Needs you", message: "Needs you" })}</Badge> : row.mine === false ? <Badge variant="secondary">{i18n._({ id: "Family", message: "Family" })}</Badge> : undefined }))} selectedId={selected?.id ?? null} onSelect={chooseTask} empty={taskTab === "needs" ? i18n._({ id: "Nothing needs you right now.", message: "Nothing needs you right now." }) : taskTab === "running" ? i18n._({ id: "Nothing is running.", message: "Nothing is running." }) : i18n._({ id: "Nothing has finished yet.", message: "Nothing has finished yet." })} backLabel={i18n._({ id: "Back to tasks", message: "Back to tasks" })} detail={selected ? <><div className="flex flex-col gap-4"><div className="flex items-center gap-3">{companion.portrait ? <Avatar><AvatarImage src={api.companionPortrait(companion.portrait)} alt={companion.name} /></Avatar> : stills[companion.id] ? <Avatar><AvatarImage src={stills[companion.id]} alt={companion.name} /></Avatar> : <SeededAvatar name={companion.name} seed={companion.id} />}<span className="font-medium">{companion.name}</span></div><Badge>{taskStatus}</Badge><h2 className="text-xl font-semibold">{selected.title}</h2>{selected.waiting_reason || selected.progress ? <p>{selected.waiting_reason || selected.progress}</p> : null}<section aria-label={i18n._({ id: "Progress", message: "Progress" })}><h3 className="font-semibold">{i18n._({ id: "Progress", message: "Progress" })}</h3><ul>{progressItems.map((line, index) => <li key={line}>{index === 0 || selected?.state === "done" || selected?.state === "failed" ? "✓ " : "• "}{line}</li>)}</ul></section>{selected.kind === "errand" ? <Link to={`/activity/tasks/${encodeURIComponent(selected.id)}`}><Button>{i18n._({ id: "Open task page", message: "Open task page" })}</Button></Link> : null}{selected.needs_you && selected.conversation_id ? <Link to={`/chat?conversation=${encodeURIComponent(selected.conversation_id)}`}><Button>{i18n._({ id: "Open source conversation", message: "Open source conversation" })}</Button></Link> : null}{selected.state === "done" && ["picture", "video", "music"].includes(selected.kind) ? <Link to={`/media/${encodeURIComponent(selected.result_ref || selected.id)}`}><Button>{i18n._({ id: "Open result", message: "Open result" })}</Button></Link> : null}</div></> : <p>{i18n._({ id: "Choose a task to see its details.", message: "Choose a task to see its details." })}</p>} />}
        </div> : null}
        {tab === "About" ? <section aria-label={i18n._({ id: "About", message: "About" })}>
      {creditsQuery.isError || lifeQuery.isError ? <Alert variant="destructive"><AlertDescription>{errorLine(creditsQuery.error ?? lifeQuery.error, i18n._({ id: "Could not load synth credits or life. Check your connection and try again.", message: "Could not load synth credits or life. Check your connection and try again." }))}</AlertDescription></Alert> : null}
      {lifeError ? <Alert variant="destructive"><AlertDescription>{lifeError}</AlertDescription></Alert> : null}
      {(creditsQuery.data?.shows.length || filmography.length || creditsQuery.data?.bands.length) ? <Section heading={i18n._({ id: "Credits", message: "Credits" })}>
        {creditsQuery.data?.shows.length ? <div><h3 className="font-semibold">{i18n._({ id: "Shows", message: "Shows" })}</h3><ul>{creditsQuery.data?.shows.map((show) => <li key={show.production_id}><p className="font-medium">{show.title} · {show.part}</p><ul>{[...show.episodes].sort((a, b) => new Date(b.aired_at).getTime() - new Date(a.aired_at).getTime()).map((episode) => <li key={episode.item_id}><Button type="button" variant="link" onClick={() => { if (mediaHost) void mediaHost.onPlay(episode.item_id, {}); }}>{episode.title}</Button></li>)}</ul></li>)}</ul></div> : null}
        {filmography.length ? <MediaShelf items={filmography} getKey={(item) => item.creation_id} getLabel={(item) => item.title} aspect="square" layout="grid" variant="plain" heading={i18n._({ id: "Filmography", message: "Filmography" })} headingStyle="eyebrow" renderItem={(item) => <SafeImage src={`/api/files/${encodeURIComponent(item.thumb_file_id)}/thumb?w=320`} alt="" kind={item.kind === "picture" ? "picture" : item.kind === "song" || item.kind === "sound" ? "music" : "video"} tintSeed={item.title} className="size-full object-cover" />} renderBadge={(item) => <Badge variant="secondary">{creditKindLabel(item.kind)}</Badge>} renderCaption={(item) => <><span className="block truncate font-medium">{item.title}</span><span className="block truncate text-supporting text-muted-foreground">{item.role} · {formatDate(item.made_at)}</span></>} onSelect={(item) => navigate(`/library?file=${encodeURIComponent(item.file_id)}`)} /> : null}
        {creditsQuery.data?.bands.length ? <div><h3 className="font-semibold">{i18n._({ id: "Bands", message: "Bands" })}</h3><ul>{creditsQuery.data?.bands.map((band) => <li key={band.made_artist_id}>{band.name} · {band.role}</li>)}</ul></div> : null}
      </Section> : null}
      {(lifeQuery.data?.beats.length || mayEditLife) ? <Section heading={i18n._({ id: "Life", message: "Life" })}>
        <ul>{lifeQuery.data?.beats.map((beat) => <li key={beat.id}><time dateTime={beat.valid_from ?? beat.at}>{beat.valid_from ?? beat.at.slice(0, 10)}</time><p>{beat.text}</p>{mayEditLife ? <Button type="button" variant="outline" disabled={forgetLife.isPending} onClick={() => forgetLife.mutate(beat.id)}>{i18n._({ id: "Forget", message: "Forget" })}</Button> : null}</li>)}</ul>
        {mayEditLife ? <form onSubmit={(event) => { event.preventDefault(); addLife.mutate(); }}><Input aria-label={i18n._({ id: "Life beat", message: "Life beat" })} maxLength={200} value={lifeText} onChange={(event) => setLifeText(event.target.value)} required /><Input aria-label={i18n._({ id: "Date", message: "Date" })} type="date" value={lifeDate} onChange={(event) => setLifeDate(event.target.value)} required /><Button type="submit" disabled={addLife.isPending || !lifeText.trim()}>{i18n._({ id: "Add", message: "Add" })}</Button></form> : null}
      </Section> : null}
      {companion.synth?.shows.length ? <Section heading={i18n._({ id: "On air", message: "On air" })}><ul>{companion.synth.shows.map((show) => <li key={show.production_id}>{show.title} · {show.part} · {companion.voice}</li>)}</ul></Section> : null}
      <Section heading={i18n._({ id: "About", message: "About" })}>
        <p>{companion.about}</p>
        {companion.pronouns ? <p className="text-sm text-muted-foreground">{i18n._({ id: "Pronouns: {pronouns}", message: "Pronouns: {pronouns}", values: { pronouns: companion.pronouns } })}</p> : null}
        {companion.interests.length > 0 ? <p className="text-sm text-muted-foreground">{i18n._({ id: "Likes: {list}.", message: "Likes: {list}.", values: { list: formatList(companion.interests) } })}</p> : null}
        <p className="text-sm text-muted-foreground">{companion.who_can_use}</p>
      </Section>
      <Section heading={i18n._({ id: "How it talks", message: "How it talks" })}>
        <dl className="grid gap-3 sm:grid-cols-2">
          {companion.dials.map((dial) => (
            <div key={dial.label}><dt className="text-sm font-medium">{dial.label}</dt><dd className="text-muted-foreground">{dial.value}</dd>
              {dial.label === "Casual chatter" && companion.speech_rate ? <SpeechRateRow companion={companion} /> : null}
            </div>
          ))}
        </dl>
      </Section>
      <Section heading={i18n._({ id: "Things it might say", message: "Things it might say" })}>
        <ul className="flex list-none flex-col gap-2 p-0">
          {companion.examples.map((line) => <li key={line}>{i18n._({ id: "“{line}”", message: "“{line}”", values: { line } })}</li>)}
        </ul>
      </Section>
      {companion.language ? <Section heading={i18n._({ id: "Language", message: "Language" })}><LanguageRow companion={companion} /></Section> : null}
      <Section heading={i18n._({ id: "Voice", message: "Voice" })}><VoiceRow companion={companion} /></Section>
      {companion.used_by ? (
        <Section heading={i18n._({ id: "Who uses it", message: "Who uses it" })}>
          <p>{i18n._({ id: "People: {list}.", message: "People: {list}.", values: { list: companion.used_by.people.length ? formatList(companion.used_by.people.map((person) => person.name)) : i18n._({ id: "nobody yet", message: "nobody yet" }) } })}</p>
      <p>{i18n._({ id: "Robots: {list}.", message: "Robots: {list}.", values: { list: companion.used_by.robots.length ? formatList(companion.used_by.robots.map((robot) => robot.name)) : i18n._({ id: "none yet", message: "none yet" }) } })}{" "}<Link to={ROBOT_SETTINGS} className="underline">{i18n._({ id: "Synth settings", message: "Synth settings" })}</Link></p>
        </Section>
      ) : null}
        </section> : null}
      </Tabs>
  </>;
}

/** The voice this synth speaks in, with a Test button that plays the same preview Settings uses. */
/** SPEECH-STYLE-03: how often this companion adds spoken-only sounds, on the same "Casual chatter" card. Adults who manage the home only; the copy is the spec's. */
function SpeechRateRow({ companion }: { companion: CompanionDetail }) {
  const rate = companion.speech_rate!;
  const queryClient = useQueryClient();
  const save = useMutation({ mutationFn: (value: string) => api.setSetting("household", rate.key, value), onSuccess: () => { void queryClient.invalidateQueries({ queryKey: [...listKey, companion.id] }); } });
  const current = rate.options.find((option) => option.value === rate.value);
  return (
    <div className="mt-2 flex flex-col gap-1">
      <Select
        aria-label={settingText(rate.key, "label", rate.label)}
        value={rate.value}
        options={rate.options.map((option) => option.value)}
        getLabel={(value) => { const option = rate.options.find((item) => item.value === value); return option ? settingText(rate.key, `option_label.${value}`, option.label) : value; }}
        disabled={save.isPending}
        onValueChange={(value) => save.mutate(value)}
      />
      {current?.text ? <p className="text-body text-muted-foreground">{settingText(rate.key, `option.${current.value}`, current.text)}</p> : null}
      {save.isError ? <Alert variant="destructive"><AlertDescription>{errorLine(save.error, i18n._({ id: "Could not save this setting. Check your connection and try again.", message: "Could not save this setting. Check your connection and try again." }))}</AlertDescription></Alert> : null}
    </div>
  );
}

/** PREP-24: the language this synth replies and speaks in for the signed-in adult. Auto follows what they write or say. */
function LanguageRow({ companion }: { companion: CompanionDetail }) {
  const language = companion.language!;
  const queryClient = useQueryClient();
  const save = useMutation({ mutationFn: (value: string) => api.setSetting(language.scope, language.key, value), onSuccess: () => { void queryClient.invalidateQueries({ queryKey: [...listKey, companion.id] }); } });
  const label = (value: string) => { const option = language.options.find((item) => item.value === value); return option ? settingText(language.key, `option_label.${value}`, option.label) : value; };
  const current = language.options.find((option) => option.value === language.value);
  return (
    <div className="flex flex-col gap-1">
      <Select aria-label={settingText(language.key, "label", language.label)} value={language.value} options={language.options.map((option) => option.value)} getLabel={label} disabled={save.isPending} onValueChange={(value) => save.mutate(value)} />
      {current?.text ? <p className="text-body text-muted-foreground">{settingText(language.key, `option.${current.value}`, current.text)}</p> : null}
      {current && !current.voiced ? <p className="text-body text-muted-foreground">{i18n._({ id: "This voice can't speak {language}. Replies are still written in it. To hear it, pick a voice that speaks {language}.", message: "This voice can't speak {language}. Replies are still written in it. To hear it, pick a voice that speaks {language}.", values: { language: label(current.value) } })}</p> : null}
      {save.isError ? <Alert variant="destructive"><AlertDescription>{errorLine(save.error, i18n._({ id: "Could not save this setting. Check your connection and try again.", message: "Could not save this setting. Check your connection and try again." }))}</AlertDescription></Alert> : null}
    </div>
  );
}

function VoiceRow({ companion }: { companion: CompanionDetail }) {
  const voices = useQuery({ queryKey: ["stack-voices"], queryFn: api.stackVoices, retry: false });
  const [preview, setPreview] = useState<VoicePreviewState>(voicePreviewPlayer.getState());
  useEffect(() => {
    const unsubscribe = voicePreviewPlayer.subscribe(setPreview);
    return () => { unsubscribe(); voicePreviewPlayer.stop(); };
  }, []);
  const queryClient = useQueryClient();
  const saveVoice = useMutation({
    mutationFn: (voiceId: string) => api.setSetting("household", companionVoiceKey(companion.id), voiceId),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: listKey }); },
  });
  const list = voices.data?.voices ?? [];
  const picker = companion.voice_setting !== null && list.length ? voiceChoices(playableVoices(list), companion.voice_setting, []) : null;
  const choice = list.length ? voiceChoices(list, companion.voice_value, [companion.voice_value]).selected : null;
  const previewId = choice ? previewIdFor(choice, list) : null;
  const testing = previewId !== null && preview.voiceId === previewId;
  const busy = testing && preview.busy;
  return (
    <div className="flex flex-col gap-2">
      <p>{companion.voice_is_own ? i18n._({ id: "Its own voice", message: "Its own voice" }) : i18n._({ id: "The voice you chose in Settings", message: "The voice you chose in Settings" })}{choice ? `: ${choice.label}` : "."}</p>
      <div>
        <Button type="button" variant="outline" disabled={previewId === null || busy} onClick={() => (testing ? voicePreviewPlayer.stop() : previewId && void voicePreviewPlayer.start(previewId))}>
          {testing && !busy ? i18n._({ id: "Stop", message: "Stop" }) : i18n._({ id: "Play a sample", message: "Play a sample" })}
        </Button>
      </div>
      {picker ? (
        <div className="flex flex-col gap-1">
          <Select
            aria-label={i18n._({ id: "Voice for this synth", message: "Voice for this synth" })}
            value={picker.selected.value}
            options={picker.options.map((option) => option.value)}
            getLabel={(value) => picker.options.find((option) => option.value === value)?.label ?? value}
            disabled={saveVoice.isPending}
            onValueChange={(value) => saveVoice.mutate(value)}
          />
          {saveVoice.isError ? <Alert variant="destructive"><AlertDescription>{errorLine(saveVoice.error, i18n._({ id: "Could not save this voice. Check your connection and try again.", message: "Could not save this voice. Check your connection and try again." }))}</AlertDescription></Alert> : null}
        </div>
      ) : null}
      {picker && picker.options.length === 1 ? <p className="text-body text-muted-foreground">{i18n._({ id: "This voice engine has one built-in voice. To give this synth another, add a voice from a short recording in Settings, AI and media, Voices.", message: "This voice engine has one built-in voice. To give this synth another, add a voice from a short recording in Settings, AI and media, Voices." })} <Link to="/settings/ai-media/voices">{i18n._({ id: "Open Voices", message: "Open Voices" })}</Link></p> : null}
      {voices.isError ? <Alert variant="destructive"><AlertDescription>{i18n._({ id: "Home can't reach its voice service. Check Repairs, then come back.", message: "Home can't reach its voice service. Check Repairs, then come back." })}</AlertDescription></Alert> : null}
      {preview.error ? <Alert variant="destructive"><AlertDescription>{preview.error}</AlertDescription></Alert> : null}
    </div>
  );
}
