/** Convert reader loudness in dB relative to reference into attenuation-only player gain. */
export function youtubePlayerGain(loudnessDb: number | null | undefined): number {
  if (loudnessDb == null || !Number.isFinite(loudnessDb)) return 1;
  return Math.min(1, 10 ** (-loudnessDb / 20));
}
