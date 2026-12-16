// T5: who is driving a coding session. Only the state lives here, so the turn engine can ask without importing the window's plumbing.
const inTerminal = new Set<string>();
export const AGENT_IN_TERMINAL = "The agent is open in Terminal. Close it there to send from here.";
export const agentInTerminal = (sessionId: string): boolean => inTerminal.has(sessionId);
export function setAgentInTerminal(sessionId: string, open: boolean): void { if (open) inTerminal.add(sessionId); else inTerminal.delete(sessionId); }
