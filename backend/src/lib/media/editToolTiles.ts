// The Edit page's tool tiles: a real still and a muted loop from the video app's own assets, the tool's name and one short line.
const asset = (dir: string, name: string, ext: string) => `/api/plugins/video/assets/${dir}/${name}.${ext}`;
const tile = (id: string, title: string, subtitle: string, dir: string, name: string) => ({ id, title, subtitle, thumbnail: asset(dir, name, "jpg"), loop: asset(dir, name, "mp4") });

export const EDIT_TOOL_ROWS: ReadonlyArray<{ id: string; title: string; subtitle: string; thumbnail: string; loop: string }> = [
  tile("studio", "Studio", "Trim, join and mix", "loops", "film"),
  tile("swap", "Swap character", "Put someone from your cast in", "showcase", "mtpl-inspirationmorningcartoon"),
  tile("voiceover", "Voiceover", "Add a voice from a line", "showcase", "mtpl-inspirationlighthousefilm"),
  tile("captions", "Captions", "Words that follow the speech", "showcase", "mtpl-inspirationcitytimelapse"),
  tile("talking-avatar", "Talking avatar", "Make someone say your line", "loops", "close-up"),
];
