// W3-F T4: the live shell of a coding session. Home relays bytes to the sandbox (backend/src/routes/codingTerminal.ts); nothing typed here is stored.
import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { TerminalView, type TerminalLink } from "@maipai/ui/src/elements/terminal-view";
import { Button } from "@maipai/ui/src/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@maipai/ui/src/ui/toggle-group";
import { Stack } from "./layout";

export const terminalSocketUrl = (id: string, at: { protocol: string; host: string } = window.location, agent = false) =>
  `${at.protocol === "https:" ? "wss" : "ws"}://${at.host}/api/code/sessions/${encodeURIComponent(id)}/terminal${agent ? "?window=agent" : ""}`;

type State = "connecting" | "open" | "closed" | "not_allowed" | "unreachable" | "old_sandbox" | "no_sandbox" | "no_engine";

function words(state: State): string | undefined {
  if (state === "connecting") return i18n._({ id: "Opening the terminal…", message: "Opening the terminal…" });
  if (state === "closed") return i18n._({ id: "The terminal closed.", message: "The terminal closed." });
  if (state === "not_allowed") return i18n._({ id: "The terminal is not available to you right now. Ask a guardian or the household owner.", message: "The terminal is not available to you right now. Ask a guardian or the household owner." });
  if (state === "old_sandbox") return i18n._({ id: "This session's sandbox is from an older version and has no terminal. Stop this session and open a new one.", message: "This session's sandbox is from an older version and has no terminal. Stop this session and open a new one." });
  if (state === "no_sandbox") return i18n._({ id: "This session has no sandbox running yet. Send it a message, then open the terminal again.", message: "This session has no sandbox running yet. Send it a message, then open the terminal again." });
  if (state === "no_engine") return i18n._({ id: "Home cannot reach the AI engine that holds the sandbox. Check the System health page, then open the terminal again.", message: "Home cannot reach the AI engine that holds the sandbox. Check the System health page, then open the terminal again." });
  if (state === "unreachable") return i18n._({ id: "The terminal could not be reached. Try again in a moment.", message: "The terminal could not be reached. Try again in a moment." });
  return undefined;
}

/** What a 1011 close means to the person, from the reason Home gave (codingTerminal.ts). */
const closeState = (reason?: string): State => reason === "old_image" ? "old_sandbox" : reason === "no_sandbox" ? "no_sandbox" : reason === "no_stack" ? "no_engine" : "unreachable";

export function TerminalPane({ id, connect = (url: string) => new WebSocket(url) }: { id: string; connect?: (url: string) => WebSocket }) {
  const [attempt, setAttempt] = useState(0);
  const [which, setWhich] = useState<"shell" | "agent">("shell");
  const [state, setState] = useState<State>("connecting");
  const [link, setLink] = useState<TerminalLink | null>(null);

  useEffect(() => {
    setState("connecting");
    const socket = connect(terminalSocketUrl(id, undefined, which === "agent"));
    socket.binaryType = "arraybuffer";
    // The view sizes itself before the socket is open, and output can arrive before it listens: both wait here.
    const unsent: (string | Uint8Array)[] = [];
    const unread: (string | Uint8Array)[] = [];
    let listener: ((chunk: string | Uint8Array) => void) | null = null;
    const send = (frame: string | Uint8Array) => { if (socket.readyState === 1) socket.send(frame as never); else if (socket.readyState === 0) unsent.push(frame); };
    socket.onopen = () => { setState("open"); for (const frame of unsent.splice(0)) socket.send(frame as never); };
    socket.onmessage = (event) => {
      const chunk = typeof event.data === "string" ? event.data : new Uint8Array(event.data as ArrayBuffer);
      if (listener) listener(chunk); else unread.push(chunk);
    };
    socket.onclose = (event: { code: number; reason?: string }) => setState(event.code === 1008 ? "not_allowed" : event.code === 1011 ? closeState(event.reason) : "closed");
    setLink({
      write: (data) => send(new TextEncoder().encode(data)),
      resize: (cols, rows) => send(JSON.stringify({ resize: { cols, rows } })),
      subscribe: (onData) => { listener = onData; for (const chunk of unread.splice(0)) onData(chunk); return () => { listener = null; }; },
    });
    return () => { socket.onclose = null; socket.close(); setLink(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `connect` is only replaced by tests; a new socket belongs to a new session or a new try.
  }, [id, attempt, which]);

  const ended = state !== "connecting" && state !== "open";
  return (
    <Stack gap="tight" className="min-h-0 flex-1 px-4 pb-4" data-slot="code-terminal">
      <ToggleGroup type="single" variant="outline" size="sm" aria-label={i18n._({ id: "What runs in the terminal", message: "What runs in the terminal" })} value={which} onValueChange={(next) => { if (next) setWhich(next as "shell" | "agent"); }}>
        <ToggleGroupItem value="shell">{i18n._({ id: "Shell", message: "Shell" })}</ToggleGroupItem>
        <ToggleGroupItem value="agent">{i18n._({ id: "Agent", message: "Agent" })}</ToggleGroupItem>
      </ToggleGroup>
      <TerminalView key={`${which}-${attempt}`} link={link} label={i18n._({ id: "Terminal", message: "Terminal" })} {...(words(state) ? { status: words(state)! } : {})} />
      {ended ? <div><Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>{i18n._({ id: "Open again", message: "Open again" })}</Button></div> : null}
    </Stack>
  );
}
