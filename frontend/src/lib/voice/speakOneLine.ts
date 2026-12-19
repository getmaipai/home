import { api } from "@/lib/api";
import { StreamingWavPlayer } from "@/lib/streamingWavPlayer";

// FEEL-1: speaks one hub-chosen line (a "say that again" after a mumble) outside a turn, so no turn scheduler is needed.
// Best effort: a voice that fails to play stays silent, the listening loop carries on.
let current: { player: StreamingWavPlayer; abort: AbortController } | null = null;

export function stopOneLine(): void {
  current?.abort.abort();
  current?.player.stop();
  current = null;
}

export async function speakOneLine(text: string): Promise<void> {
  stopOneLine();
  const abort = new AbortController();
  let player: StreamingWavPlayer | null = null;
  try {
    const response = await api.streamSpeech(text, abort.signal);
    player = new StreamingWavPlayer({ rate: false });
    current = { player, abort };
    const reader = response.body?.getReader();
    if (!reader) return;
    for (;;) {
      const { done, value } = await reader.read();
      if (done || current?.player !== player) break;
      player.addChunk(value);
    }
    await player.finish();
  } catch {
    player?.stop();
  } finally {
    if (current?.player === player) current = null;
  }
}
