// What a finished clip of each film type must look like. `look` goes to the clip engine and says only what IS in the frame: the engines have no
// negative prompt, so a noun in an "Avoid" list (mouth, teeth, door, camera) reads as something to draw. `avoid` keeps the owner's intent for
// the checks and the docs and is never sent. Model-neutral wording only.
export interface FilmTypeGuide { look: string; avoid: string }

const GUIDES: Record<string, FilmTypeGuide> = {
  "talking-head": {
    look: "A photorealistic talking-head video: one person sitting upright, facing the lens as in a one-on-one conversation. A steady medium close-up from the chest up, the face centered with the eyes in the upper third and a little space above the head, at eye level on a fixed tripod. Soft, even window light on the face against a plain, softly lit background. The person speaks quietly in a calm, low, relaxed voice: a small relaxed mouth, lips closing gently between words, a still jaw and a steady head, eyes on the lens, an easy blink now and then, hands out of frame. The whole shot is one continuous take in one place; the face, clothing, light and background stay exactly as in the first frame.",
    avoid: "camera movement, pan, tilt, shake or zoom; looking away or off-screen; hand gestures or large body movement; a wide-open mouth, shouting, exaggerated mouth, emotion or expression; any change of face, clothing, hair or body; unnatural teeth, merged teeth, distorted lips or facial warping; background movement, light changes, extra objects or people; text, subtitles, logos, transitions or effects; jitter, flicker, robotic or sudden movement; cropping any part of the head; a wide or medium-wide shot where the face is small",
  },
  "doorbell-camera": {
    look: "A photorealistic wide-angle recording of a front porch, from a fixed spot on the wall about four feet above the porch floor, angled slightly toward the centre of the front walkway, like a Ring-style home recording. The picture shows only the outdoors: the porch floor in the foreground, the steps down, a white railing on the right, the front walkway, the lawn and the street beyond; at most a narrow strip of plain pale wall at the far left edge. Authentic wide-angle security-footage perspective, natural daylight, fixed framing. One delivery person only, walking forward at a calm, ordinary pace with each foot planted on the ground: they stand still for a moment after setting the package down, then step away naturally; the package stays exactly where it is put.",
    avoid: "an open door in the frame; any door, door frame edges or a hand on a door; a doorbell, camera or any device visible in the footage; a video looking at a front door; filming from inside the house or through an open doorway; the camera facing sideways across the doorway; the camera on the right side, or on a side or perpendicular wall; wall surfaces or a doorway frame filling the sides of the picture; a third-person view showing the visitor and a door together; any visible interior of the house; a package that vanishes, moves by itself or is picked up again; a second person, a duplicate of the delivery person or anyone else in the frame; a stiff, gliding, jerky or running walk; camera movement, zooming, tracking or angle changes; cinematic effects, background blur or dramatic lighting; scene transitions, distorted anatomy, disappearing objects or artificial overlays",
  },
};

/** The guide of a film type, or null when the type has none. */
export function filmTypeGuide(preset: string | undefined): FilmTypeGuide | null {
  return (preset && GUIDES[preset]) || null;
}

/** The clip prompt: the motion and line as before, then the type's look paragraph. The Avoid list is never sent (see the top of this file). */
export function clipPrompt(base: string, guide: FilmTypeGuide | null | undefined): string {
  return guide ? `${base} ${guide.look}` : base;
}
