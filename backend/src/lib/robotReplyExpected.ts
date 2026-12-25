// REPLY-EXPECTED-01: a spoken question opens the microphone. One rule for every line Home gives a robot to say: when the line's last
// sentence is a question, a reply is expected, the robot is told to keep listening (the `listen` message on the voice wire, carried by
// commons bot-host speech/reply_window.py) and the first thing heard afterwards counts as the answer, with the usual echo, loudspeaker
// and dismissal checks. A line nobody will listen after (a handling line, a recorded clip) must not ask anything: `maySayUnheard`.

/** Seconds a person gets to answer a question the robot asked: the 8 s follow-up window plus 7, the same sum commons uses. */
export const REPLY_WINDOW_S = 15;
export const REPLY_WINDOW_MS = REPLY_WINDOW_S * 1000;

/** True when the last sentence of a spoken line is a question. */
export function replyExpected(line: string | null | undefined): boolean {
  if (!line) return false;
  return /[?？]$/.test(line.trim().replace(/["'”’)\]*_\s]+$/u, ""));
}

/** A line nobody listens after may be said only when it asks nothing, anywhere in it. */
export function maySayUnheard(line: string): boolean {
  return line.trim() !== "" && !/[?？]/.test(line);
}

/** The voice-wire message that tells a robot to keep listening for the answer. */
export function listenMessage(): { type: "listen"; reason: "reply_expected"; seconds: number } {
  return { type: "listen", reason: "reply_expected", seconds: REPLY_WINDOW_S };
}
