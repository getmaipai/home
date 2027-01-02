// SHARE-AUDIO-01: "Share audio" on a reply. Making the file takes a while and a browser only opens its share sheet
// from a tap, so the file is made first and the finished notice carries the button.
import { i18n } from "@lingui/core";
import { notify } from "@/lib/notify";
import { makeReplyAudio } from "@/lib/replyAudio";
import { saveClip, shareClip } from "@/lib/shareClip";

const NOTICE = "share-reply-audio";
const NAME = "reply.wav";
let running: AbortController | null = null;

export async function shareReplyAudio(text: string): Promise<void> {
  running?.abort();
  const mine = (running = new AbortController());
  notify.info(i18n._({ id: "Making the audio…", message: "Making the audio…" }), {
    id: NOTICE,
    duration: Infinity,
    cancel: { label: i18n._({ id: "Cancel", message: "Cancel" }), onClick: () => mine.abort() },
  });
  try {
    const blob = await makeReplyAudio(text, mine.signal);
    if (mine.signal.aborted) return;
    const prepared = { blob, name: NAME };
    const files = [new File([blob], NAME, { type: blob.type })];
    const shares = typeof navigator.share === "function" && navigator.canShare?.({ files }) === true;
    notify.success(i18n._({ id: "The audio is ready.", message: "The audio is ready." }), {
      id: NOTICE,
      duration: Infinity,
      dismissible: true,
      action: {
        label: shares ? i18n._({ id: "Share", message: "Share" }) : i18n._({ id: "Download", message: "Download" }),
        onClick: () => { void shareClip({ prepared, title: NAME, nav: navigator, fallback: () => saveClip({ blob, url: "", name: NAME }) }); },
      },
      cancel: { label: i18n._({ id: "Close", message: "Close" }), onClick: () => {} },
    });
  } catch {
    // A newer request or Cancel took over; there is nothing to report.
    if (mine.signal.aborted) return void (running === mine && notify.dismiss(NOTICE));
    notify.problem(i18n._({ id: "Home could not make the audio. Check that voice is ready, then try again.", message: "Home could not make the audio. Check that voice is ready, then try again." }), { id: NOTICE });
  }
}
