// VOICES-10: plays a whole short clip the browser can decode (FLAC, MP3), the way a packaged library voice arrives. The streaming WAV
// player stays the player for rendered speech; this one collects the bytes, decodes them once and plays them.
export class BufferedClipPlayer {
  onEnded?: () => void;
  private chunks: Uint8Array[] = [];
  private context: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private stopped = false;

  addChunk(chunk: Uint8Array) { this.chunks.push(chunk); }

  /** Decodes and starts the clip. Rejects with a plain message when the browser cannot decode it, so the controller shows it. */
  async finish() {
    const total = this.chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const chunk of this.chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
    this.chunks = [];
    if (this.stopped) return;
    const context = new AudioContext();
    this.context = context;
    let buffer: AudioBuffer;
    try { buffer = await context.decodeAudioData(bytes.buffer as ArrayBuffer); }
    catch { throw new Error("This browser could not play that clip. Try another voice, or update your browser."); }
    if (this.stopped) return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => this.onEnded?.();
    this.source = source;
    source.start();
  }

  stop() {
    this.stopped = true;
    try { this.source?.stop(); } catch { /* already stopped */ }
    this.source = null;
    void this.context?.close().catch(() => {});
    this.context = null;
  }
}
