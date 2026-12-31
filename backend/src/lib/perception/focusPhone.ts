// A focus task a person asked for ("watch me focus", "watch me stay off my phone"): once the phone that was in view has been put away,
// say so warmly, one time per session. Only Look's object labels are read; no model call, no picture kept, memory only.
import { activeTask, noteFinding, type TaskSession } from "@/lib/perception/taskSession";

const FOCUS_RE = /\b(focus|phone|study|concentrat)/i; // rule: what makes a task the person asked for a focus task
const PHONE = "cell phone";
/** Looks in a row without the phone before it counts as put down, so one missed detection is not praise. */
const GONE_LOOKS = 2;
const PRAISE = "Nice, the phone is down. Keep going.";

const states = new WeakMap<TaskSession, { sawPhone: boolean; gone: number }>();

export function onFocusLook(deviceId: string, labels: readonly string[], now: number): void {
  const session = activeTask(deviceId, now);
  if (!session || !FOCUS_RE.test(session.what)) return;
  let state = states.get(session);
  if (!state) states.set(session, (state = { sawPhone: false, gone: 0 }));
  if (labels.includes(PHONE)) { state.sawPhone = true; state.gone = 0; return; }
  // Someone who left the frame has not put anything down.
  if (!state.sawPhone || !labels.includes("person")) return;
  state.gone += 1;
  if (state.gone >= GONE_LOOKS) noteFinding(deviceId, { kind: "praise", say: PRAISE }, now);
}
