import type { OpenRest } from "./openMouth";

/** COMP-22: the shapes the instant procedural pack passes between its steps (rig, shapes, idle clip, talking clip, delivery). */
export interface Point { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }

export interface RigInput {
  /** The character's cutout, an RGBA PNG. */
  cutout: Buffer;
  /** The mouth box in the cutout's pixels. */
  mouthBox: Box;
  /** One outline per eye, in the cutout's pixels. */
  eyes: Point[][];
  /** The face height in pixels; four mouth-box heights when absent. */
  faceHeight?: number;
}

export interface RigEye {
  outline: Point[];
  center: Point;
  /** One byte per pixel of the frame (w * h), 255 inside the eyeball, 0 elsewhere. */
  mask: Buffer;
  /** Where a blink's lid is drawn: the eyeball mask clipped to the marked outline (the mask itself when the mark is rough). Same layout as `mask`. */
  lidMask: Buffer;
  /** A plain dot eye (a small dark disc on a flat face): it blinks as a short line, not as a lid. */
  dot?: boolean;
}

export interface Rig {
  frame: { w: number; h: number };
  mouth: { box: Box; /** The rest mouth line as points left to right. */ curve: Point[] };
  eyes: RigEye[];
  neckY: number;
  faceHeight: number;
  /** The cutout the rig was built from (the same RGBA PNG), so later steps need nothing else. Added to the agreed shape. */
  cutout: Buffer;
  /** Set when the reference picture showed an open mouth: `cutout` is then the picture with the mouth closed, and this holds the original. */
  openRest?: OpenRest;
}
