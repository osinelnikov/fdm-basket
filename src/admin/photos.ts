/** Sizes of the files the admin page makes from a chosen photo; pure, so the rules can be tested without a browser. */

/** The size that fits within `max` pixels on its longer side, keeping the proportions; never larger than the original. */
export function fitSize(width: number, height: number, max: number): { w: number; h: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) };
}

/** JPEG quality of the display file and of the thumbnail. */
export const DISPLAY_QUALITY = 0.82;
export const THUMB_QUALITY = 0.8;
