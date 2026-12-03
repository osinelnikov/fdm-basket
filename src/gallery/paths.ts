/** Names and published addresses of gallery files; shared by the data rules, the admin area and the gallery page. */

/** YYYY-MM-DD, then a slug of lowercase letters and digits in words joined by single hyphens, at most 40 characters. */
export const ALBUM_ID = /^\d{4}-\d{2}-\d{2}-(?=[a-z0-9-]{1,40}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Ten lowercase hex digits. */
export const PHOTO_ID = /^[0-9a-f]{10}$/;

/**
 * A photo is named after the git id of its display file, so the same file added twice is caught
 * and one address always holds the same content.
 */
export const photoIdOf = (displayBlob: string): string => displayBlob.slice(0, 10);

/** Longest side of a photo as displayed. */
export const MAX_DISPLAY_SIDE = 1600;

/** Longest side of a thumbnail. */
export const MAX_THUMB_SIDE = 480;

/** Largest gallery file the admin API accepts: as base64 in JSON it still fits the 2 MiB request limit. */
export const MAX_PHOTO_BYTES = Math.floor(1.4 * 1024 * 1024);

export type PhotoVariant = 'display' | 'thumb';

/** Address under the site root, e.g. /photos/2026-11-30-derby/a1b2c3d4e5.thumb.jpg. */
export const photoUrl = (album: string, photo: string, variant: PhotoVariant): string =>
  `/photos/${album}/${photo}${variant === 'thumb' ? '.thumb' : ''}.jpg`;

/** Whether a site address is that of a gallery file, e.g. /photos/2026-11-30-derby/a1b2c3d4e5.thumb.jpg. */
export function isPhotoUrl(path: string): boolean {
  const m = /^\/photos\/([^/]+)\/([^/]+?)(?:\.thumb)?\.jpg$/.exec(path);
  return m !== null && ALBUM_ID.test(m[1]) && PHOTO_ID.test(m[2]);
}
