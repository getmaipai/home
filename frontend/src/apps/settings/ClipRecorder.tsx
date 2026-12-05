import { i18n } from "@lingui/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { audioBlobToWav } from "@/apps/people/voiceEnrollment";

const CLIP_RATE = 24_000;
const MAX_SECONDS = 30;

/** VOICES-04: record a voice clip in the browser. The recorder makes WebM or MP4, which the voice engine cannot read, so the
 * take is converted to a mono WAV before it is handed over as a file, the same as an upload. It stops by itself at 30 seconds. */
export function ClipRecorder({ onClip, disabled = false, convert = audioBlobToWav }: { onClip: (file: File) => void; disabled?: boolean; convert?: (blob: Blob, rate: number) => Promise<Blob> }) {
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [recording, setRecording] = useState(false);
  const [converting, setConverting] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); streamRef.current?.getTracks().forEach((track) => track.stop()); }, []);

  async function start() {
    setMessage("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      streamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      chunksRef.current = [];
      recorder.ondataavailable = (event) => { if (event.data.size) chunksRef.current.push(event.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        setConverting(true);
        try {
          const wav = await convert(new Blob(chunksRef.current, { type: recorder.mimeType }), CLIP_RATE);
          onClip(new File([wav], "recording.wav", { type: "audio/wav" }));
          setMessage(i18n._({ id: "Recording ready.", message: "Recording ready." }));
        } catch { setMessage(i18n._({ id: "That recording could not be read. Record it again.", message: "That recording could not be read. Record it again." })); }
        finally { setConverting(false); }
      };
      recorder.start();
      setRecording(true);
      timerRef.current = setTimeout(stop, MAX_SECONDS * 1000);
    } catch { setMessage(i18n._({ id: "Microphone access is unavailable. Check your browser permission and try again.", message: "Microphone access is unavailable. Check your browser permission and try again." })); }
  }

  function stop() {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    recorderRef.current?.stop();
    setRecording(false);
  }

  return <div className="flex flex-col gap-1">
    <div><Button type="button" variant="outline" onClick={recording ? stop : () => void start()} disabled={disabled || converting}>{recording ? i18n._({ id: "Stop recording", message: "Stop recording" }) : i18n._({ id: "Record a clip", message: "Record a clip" })}</Button></div>
    {message ? <p role="status" className="text-body text-muted-foreground">{message}</p> : null}
  </div>;
}
