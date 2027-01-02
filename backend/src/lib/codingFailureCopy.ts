// CODE-FIX-01: the one map from a Code turn's failure reason code to a plain sentence with the next step, in the same style as lib/jobQueueCopy.ts.
// Rule 6a: the code is all that is stored or logged (never the error text); the sentence is made here, from the code, when a session is sent to the app.
// A person never sees a code. An unknown code reads as the generic line.
import { localFailureLine } from "@/lib/codingLocalFailureCopy";

/** The reason codes a failed turn keeps (`CodingTurnError.reason`, `SandboxClientError.reason`, `restarted` from a restart) and the sentence each one reads as. */
export const CODING_FAILURE_COPY = {
  feature_missing: "The coding engine is too old for this. Ask an admin to update it in Settings, then tap Retry.",
  lock_not_ready: "The sandbox is not ready yet. Wait a minute, then tap Retry.",
  unavailable: "Home could not reach the AI engine. Check that it is running, then tap Retry.",
  gateway_unreachable: "The coding gateway is not ready. Wait a minute, then tap Retry. If it keeps happening, ask an admin to check Settings, AI and media, Coding.",
  gateway_port_in_use: "Another program is using the port the coding gateway needs. Ask an admin to close it or change the gateway port in Settings, AI and media, Coding, then tap Retry.",
  agent_exit: "The coding agent quit unexpectedly. Tap Retry.",
  model_refused: "The AI engine refused Home's request. Ask an admin to check the AI engine's connection in Settings, then tap Retry.",
  model_failed: "The AI engine failed while answering. Check that it is running, then tap Retry.",
  bad_request: "The sandbox refused that step. Tap Retry, and if it fails again ask an admin to check Settings, AI and media, Coding.",
  failed: "The sandbox could not finish that step. Tap Retry, and if it fails again ask an admin to check Settings, AI and media, Coding.",
  restarted: "Home restarted while this was stopped. Nothing is running. Tap Resume to carry on from where it stopped.",
  restarted_before_start: "Home restarted before this started. Nothing is running. Tap Retry to send it again.",
  computer_offline: "Your computer lost its connection to Home. Wake it, check its MaiPai helper is running, then tap Retry.",
  folder_not_allowed: "The computer does not allow that folder. Add it in the helper's window there, then tap Retry.",
  sandbox_missing: "The computer has no sandbox to work in, so nothing ran. Open the MaiPai helper there to see what to install, then tap Retry.",
  sandbox_leaks: "The computer's sandbox failed its safety check, so nothing ran. Open the MaiPai helper there to see what to fix, then tap Retry.",
  stopped: "The work was stopped on the computer. Tap Retry to run it again.",
  update_pending: "The computer's helper is waiting to update. Let it finish, then tap Retry.",
  no_access: "You no longer have access to that computer, so it stopped. Ask an admin to give it to you, then tap Retry.",
  over_ceiling: "That computer is not set to allow that much access, so nothing ran. Raise its limit with the helper on that computer, then tap Retry.",
  hub_data_refused: "That folder holds Home's own data, so nothing ran. Pick another folder and tap Retry, or ask an admin to allow Home's data.",
  agent_config: "That folder has its own agent settings (a .pi folder), so nothing ran. Remove them or pick another folder, then tap Retry.",
  outside_quota: "This agent has reached its usage limit. Wait for the limit to reset (Settings, Account, Agent accounts shows when), then tap Retry.",
  outside_version: "The installed agent program does not match what Home expects. Ask an admin to update the coding component with the Stack, then tap Retry.",
  outside_network: "Home could not reach the agent's online service. Check the internet connection, then tap Retry.",
  outside_login: "Your account was signed out, so the agent stopped. Your work is saved. Reconnect your account in Settings, Account, Agent accounts, then tap Retry to carry on.",
  api_key_refused: "Anthropic did not accept your API key. Remove it and save a new one in Settings, Account, Agent accounts, then tap Retry.",
  api_limit: "Your Anthropic account is at its limit. Wait a little, or check the limits in the Anthropic console, then tap Retry.",
  quiet_stop: "The agent went quiet for too long, so Home stopped it. Nothing is running. Tap Retry, or send a message to carry on.",
  timed_out: "The model took too long to answer, so the work was stopped. Tap Retry, or ask an admin to check the AI engine.",
  session_max_time: "This session reached its time limit, so its agent was stopped. Your files are kept. Tap Retry to start it again, or ask an admin to raise the limit in Settings, AI and media, Coding.",
  session_idle_stop: "This session sat unused for a while, so its agent was stopped. Your files are kept. Tap Retry to start it again.",
  agent_unverified: "The computer's helper could not check its coding agent, so nothing ran. Install the agent again on that computer, then tap Retry.",
} as const;

export type CodingFailureCode = keyof typeof CODING_FAILURE_COPY;

const GENERIC = "The agent stopped because of a problem on this computer. Tap Retry, or ask an admin to check Settings, AI and media, Coding.";

/** The plain sentence, with its next step, for a stored reason code. Any other code reads as the generic line. */
export function codingFailureLine(code: string | undefined | null): string {
  return code && Object.prototype.hasOwnProperty.call(CODING_FAILURE_COPY, code) ? CODING_FAILURE_COPY[code as CodingFailureCode] : (code ? localFailureLine(code) : null) ?? GENERIC;
}
