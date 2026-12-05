// What a finished clip of each film type must look like, and what it must not do: the clip engine gets both in plain words
// (a positive look paragraph and an "Avoid" list), the way the leaders prompt a talking head. Model-neutral wording only.
export interface FilmTypeGuide { look: string; avoid: string }

const GUIDES: Record<string, FilmTypeGuide> = {
  "talking-head": {
    look: "A photorealistic talking-head video: one person sitting upright and facing the camera as in a one-on-one conversation. A close-up or medium close-up, head and shoulders, the face large in the frame and the whole head visible with space above it, the camera at eye level and locked off. Soft, even studio light on the face against a simple, neutral background. The person speaks quietly and calmly in a low, relaxed voice, with small, natural mouth and jaw movements and the mouth never opening wide; steady eye contact, occasional blinks, subtle eyebrow movement, slight nods and natural breathing. Movement is restrained, believable and continuous; appearance, position, light and background stay the same throughout.",
    avoid: "camera movement, pan, tilt, shake or zoom; looking away or off-screen; hand gestures or large body movement; a wide-open mouth, shouting, exaggerated mouth, emotion or expression; any change of face, clothing, hair or body; unnatural teeth, merged teeth, distorted lips or facial warping; background movement, light changes, extra objects or people; text, subtitles, logos, transitions or effects; jitter, flicker, robotic or sudden movement; cropping any part of the head; a wide or medium-wide shot where the face is small",
  },
  "doorbell-camera": {
    look: "A photorealistic residential porch security-camera recording from a camera fixed flat on an exterior wall about four feet above the porch floor, its lens facing outward and angled slightly toward the centre of the front walkway, like a Ring-style wide-angle home camera. The picture shows only the outdoors: the porch floor in the foreground, the steps down, a white railing on the right, the front walkway, the lawn and the street beyond; at most a narrow strip of plain pale wall at the far left edge and nothing else of the house. Authentic wide-angle security-camera perspective, natural daylight, realistic movement and fixed framing. One delivery person only, walking at a calm, ordinary pace: they stand still for a moment after setting the package down, then step away naturally; a package stays exactly where it is put.",
    avoid: "an open door in the frame; any door, door frame edges or a hand on a door; a doorbell, camera or any device visible in the footage; a video looking at a front door; filming from inside the house or through an open doorway; the camera facing sideways across the doorway; the camera on the right side, or on a side or perpendicular wall; wall surfaces or a doorway frame filling the sides of the picture; a third-person view showing the visitor and a door together; any visible interior of the house; a package that vanishes, moves by itself or is picked up again; a second person, a duplicate of the delivery person or anyone else in the frame; a stiff, gliding, jerky or running walk; camera movement, zooming, tracking or angle changes; cinematic effects, background blur or dramatic lighting; scene transitions, distorted anatomy, disappearing objects or artificial overlays",
  },
};

/** The guide of a film type, or null when the type has none. */
export function filmTypeGuide(preset: string | undefined): FilmTypeGuide | null {
  return (preset && GUIDES[preset]) || null;
}

/** The clip prompt: the motion and line as before, then the type's look paragraph and its Avoid list. */
export function clipPrompt(base: string, guide: FilmTypeGuide | null | undefined): string {
  return guide ? `${base} ${guide.look} Avoid: ${guide.avoid}.` : base;
}
