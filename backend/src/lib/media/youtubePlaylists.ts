// YT-HLS-01 / YT-HEVC-01: every address in a Stack playlist is rewritten to a signed Home address, or its line is dropped.
export type PlaylistSession = { tracks: { id: string; kind: string; height?: number }[]; height: number };

/** A live stream's parts are `live-N_sSEQUENCE`; every rule about a part is its track's. */
export const trackOfSegment = (id: string): string => /^(live-\d+)_s\d+$/.exec(id)?.[1] ?? id;

export function allowedTrack(
  s: PlaylistSession,
  part: string,
): boolean {
  const id = trackOfSegment(part);
  return s.tracks.some((track) =>
    track.id === id &&
    (track.kind !== "video" || !track.height || track.height <= s.height)
  );
}

export function rewriteMasterPlaylist(
  text: string,
  s: PlaylistSession,
  signedUrl: (kind: string, id: string) => string,
): string {
  const lines = text.split(/\r?\n/);
  const output: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const uri = lines[index + 1]?.trim() ?? "";
      const id = trackFromUri(uri);
      if (id && allowedTrack(s, id)) output.push(line, signedUrl("media", id));
      index++;
      continue;
    }
    if (line.startsWith("#EXT-X-MEDIA:")) {
      const uri = /URI="([^"]+)"/.exec(line)?.[1];
      if (!uri) {
        output.push(line);
        continue;
      }
      if (/^subtitles\/[A-Za-z0-9_-]+\.m3u8$/.test(uri)) {
        const lang = uri.slice("subtitles/".length);
        output.push(line.replace(uri, signedUrl("subtitle", lang)));
        continue;
      }
      const id = trackFromUri(uri);
      if (
        id && allowedTrack(s, id) &&
        s.tracks.find((track) => track.id === id)?.kind === "audio"
      ) output.push(line.replace(uri, signedUrl("media", id)));
      continue;
    }
    if (line.startsWith("#EXT-X-I-FRAME-STREAM-INF:")) {
      const uri = /URI="([^"]+)"/.exec(line)?.[1];
      const id = uri ? trackFromUri(uri) : null;
      if (uri && id && allowedTrack(s, id)) {
        output.push(line.replace(uri, signedUrl("media", id)));
      }
      continue;
    }
    if (line.startsWith("#") && line.includes("URI=")) continue;
    if (line.startsWith("#") || !line.trim()) {
      output.push(line);
      continue;
    }
    const id = trackFromUri(line.trim());
    if (id && allowedTrack(s, id)) output.push(signedUrl("media", id));
  }
  return output.join("\n");
}

export function rewriteMediaPlaylist(
  text: string,
  s: PlaylistSession,
  signedUrl: (id: string) => string,
  onSegment?: (id: string, seconds: number) => void,
): string {
  let seconds = 0;
  return text.split(/\r?\n/).map((line) => {
    if (line.startsWith("#EXTINF:")) seconds = Number.parseFloat(line.slice(8)) || 0;
    if (line.startsWith("#EXT-X-MAP:")) {
      const uri = /URI="([^"]+)"/.exec(line)?.[1];
      const match = uri ? /^\.\.\/tracks\/([A-Za-z0-9_-]+)$/.exec(uri) : null;
      return match && allowedTrack(s, match[1]!)
        ? line.replace(uri!, signedUrl(match[1]!))
        : "";
    }
    if (line.startsWith("#") && line.includes("URI=")) return "";
    if (line.startsWith("#") || !line.trim()) return line;
    const match = /^\.\.\/tracks\/([A-Za-z0-9_-]+)$/.exec(line.trim());
    if (!match || !allowedTrack(s, match[1]!)) return "";
    onSegment?.(match[1]!, seconds);
    return signedUrl(match[1]!);
  }).join("\n");
}

function trackFromUri(uri: string): string | null {
  const match = /^(?:hls\/)?([A-Za-z0-9_-]+)\.m3u8$/.exec(uri) ??
    /^([A-Za-z0-9_-]+)$/.exec(uri);
  return match?.[1] ?? null;
}
export function rewriteHevc(text: string, uri: (file: string) => string) {
  const allowedFile = (value: string): string | null => {
    const file = value.split("/").at(-1) ?? "";
    return /^(?:index\.m3u8|init\.mp4|\d+\.m4s)$/.test(file) ? file : null;
  };
  return text.split(/\r?\n/).map((line) => {
    if (line.startsWith("#")) {
      if (!line.includes("URI=")) return line;
      let valid = true;
      const rewritten = line.replace(
        /URI="([^"]+)"/g,
        (_all, value: string) => {
          const file = allowedFile(value);
          if (!file) {
            valid = false;
            return "";
          }
          return `URI="${uri(file)}"`;
        },
      );
      return valid ? rewritten : "";
    }
    if (!line.trim()) return line;
    const file = allowedFile(line.trim());
    return file ? uri(file) : "";
  }).join("\n");
}
