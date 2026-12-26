// CODE-UI-04: the small New session card over a session (friend's design, reference 2 panel 7). Command N opens it. It shows where the new session
// runs and what the agent may do, starting from this session's own choices; Start opens the new-session page with them (in chat, its dialog), so the first message is typed
// there and this chat stays as it is.
import { useSelfEditConfirm } from "./useSelfEditConfirm";
import { useEffect, useState } from "react";
import { i18n } from "@lingui/core";
import { useLocation, useNavigate } from "react-router-dom";
import { openNewSessionLike } from "@/lib/newSessionLike";
import { CHAT_COMMAND_SHORTCUTS } from "@/apps/chat/chatCommands";
import { getIcon } from "@maipai/ui/src/icons";
import { Button } from "@maipai/ui/src/ui/button";
import { Select } from "@maipai/ui/src/primitives/Select";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@maipai/ui/src/dashboard/components/ui/dropdown-menu";
import { codeApi, DEFAULT_ENVIRONMENT_ID, type CodeEnvironments, type CodeSession } from "./codeApi";
import { environmentWords } from "./NewSession";
import { modeName } from "./codeWords";
import { modeHelp } from "./codeTranscript";
import { whereWords } from "./SessionRow";
import { ProjectFolder } from "./ProjectFolder";
import { newSessionHereHref } from "./newSessionHere";

const ChevronDownIcon = getIcon("chevron-down");
// Browsers keep Command N for a new window, so the card names Home's own new-chat keys (the same table the shortcut sheet reads).
const NEW_KEYS = (CHAT_COMMAND_SHORTCUTS.find((c) => c.id === "new-chat")?.shortcut ?? "").replace("⌘/Ctrl", /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "") ? "⌘" : "Ctrl");
const MODES: CodeSession["mode"][] = ["ask", "auto_edit", "plan"];

/** The new-session page link carrying the card's choices. */
export function newSessionChoicesHref(id: string, mode: CodeSession["mode"], folder: string, environment?: string): string {
  const params = new URLSearchParams({ mode });
  if (folder) params.set("folder", folder);
  if (environment) params.set("env", environment);
  return `${newSessionHereHref(id)}&${params.toString()}`;
}

/** The card's inside; SessionView draws the kit Dialog around it (rule 9: no Home wrapper whose root is a kit Element). */
export function NewSessionChoices({ session, computer, speaker, onClose }: { session: CodeSession; computer?: string | undefined; speaker?: string | undefined; onClose: () => void }) {
  const navigate = useNavigate();
  // In chat the dialog opens right there; the old Code screen (which has no chat dialog) still goes to the new-session page.
  const inChat = useLocation().pathname.startsWith("/chat");
  const [mode, setMode] = useState<CodeSession["mode"]>(session.mode);
  const confirmMode = useSelfEditConfirm(setMode);
  const hubFolder = session.repo.kind === "hub_folder";
  const [folder, setFolder] = useState((session.repo.path ?? "").replace(/^projects\//, ""));
  // CODE-UX-02 (N1): the environment pick the new-session page carries, shown here only once there is more than one to choose between.
  const [available, setAvailable] = useState<CodeEnvironments | null>(null);
  useEffect(() => { let live = true; codeApi.environments().then((reply) => { if (live) setAvailable(reply); }).catch(() => undefined); return () => { live = false; }; }, []);
  const options = available?.environments ?? [];
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const environment = environmentId && options.some((e) => e.id === environmentId) ? environmentId : available?.default_id ?? DEFAULT_ENVIRONMENT_ID;
  const row = "bg-foreground/[0.04] flex min-h-11 items-center justify-between gap-3 rounded-xl px-3.5 text-row";
  const value = "text-muted-foreground min-w-0 truncate";
  return <div data-slot="code-new-session-card" className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{i18n._({ id: "New session", message: "New session" })}</DialogTitle>
        <DialogDescription>{i18n._({ id: "Starts fresh. This chat stays as it is.", message: "Starts fresh. This chat stays as it is." })}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        {computer ? <div className={row} data-slot="code-new-computer"><span>{i18n._({ id: "Computer", message: "Computer" })}</span><span className={value}>{computer}</span></div> : null}
        <div className={row} data-slot="code-new-folder">
          <span>{i18n._({ id: "Folder", message: "Folder" })}</span>
          {hubFolder ? <ProjectFolder value={folder} onChange={setFolder} /> : <span className={value}>{whereWords(session.repo)}</span>}
        </div>
        {options.length > 1 ? <div className={row} data-slot="code-new-environment">
          <span>{i18n._({ id: "Environment", message: "Environment" })}</span>
          <Select aria-label={i18n._({ id: "Environment", message: "Environment" })} value={environment} onValueChange={setEnvironmentId}
            options={options.map((e) => e.id)} getLabel={(id) => { const found = options.find((x) => x.id === id); return found ? environmentWords(found, options) : id; }} />
        </div> : null}
        <div className={row} data-slot="code-new-mode">
          <span>{speaker ? i18n._({ id: "{name} may", message: "{name} may", values: { name: speaker } }) : i18n._({ id: "The agent may", message: "The agent may" })}</span>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label={i18n._({ id: "What the agent may do", message: "What the agent may do" })} />}>
              {modeName(mode)}<ChevronDownIcon aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={mode} onValueChange={(next) => confirmMode.pick(next as CodeSession["mode"])}>
                {MODES.map((m) => <DropdownMenuRadioItem key={m} value={m}>
                  <span className="flex flex-col"><span>{modeName(m)}</span><span className="text-muted-foreground text-supporting">{modeHelp(m)}</span></span>
                </DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {confirmMode.dialog}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>{i18n._({ id: "Not now", message: "Not now" })}</Button>
        <Button onClick={() => {
          onClose();
          if (inChat) openNewSessionLike({ sessionId: session.id, mode, ...(hubFolder && folder ? { folder } : {}), ...(options.length > 1 ? { environment } : {}) });
          else navigate(newSessionChoicesHref(session.id, mode, hubFolder ? folder : "", options.length > 1 ? environment : undefined));
        }}>{i18n._({ id: "Start", message: "Start" })}</Button>
      </DialogFooter>
      <p className="text-muted-foreground text-supporting text-center">{i18n._({ id: "Also: {keys}", message: "Also: {keys}", values: { keys: NEW_KEYS } })}</p>
  </div>;
}
