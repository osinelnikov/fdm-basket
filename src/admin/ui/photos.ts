import { MAX_DISPLAY_SIDE, MAX_PHOTO_BYTES, MAX_THUMB_SIDE } from '../../gallery/paths.ts';
import { readJpeg } from '../../gallery/jpeg.ts';
import { toBase64 } from '../api.ts';
import { DISPLAY_QUALITY, THUMB_QUALITY, fitSize } from '../photos.ts';

/**
 * Turns a chosen picture into the two JPEG files the gallery publishes. Drawing on a canvas applies the
 * camera's rotation and leaves out every piece of metadata, the camera position included.
 */

export interface PreparedPhoto {
  display: Uint8Array;
  thumb: Uint8Array;
  /** Size of the display file. */
  w: number;
  h: number;
  /** The thumbnail as a data: address, for the preview (the page allows data: images, not blob:). */
  preview: string;
}

async function decode(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // Older Safari rejects the options; it applies the rotation anyway.
    return createImageBitmap(file);
  }
}

function draw(source: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('the browser cannot draw the picture');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return canvas;
}

/** JPEG bytes of the canvas; a browser that would silently make another format is refused. */
async function jpeg(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob || blob.type !== 'image/jpeg') throw new Error('the browser cannot save the picture as JPEG');
  return new Uint8Array(await blob.arrayBuffer());
}

/** The display file and thumbnail of a picture, checked the way the site build checks them. */
export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await decode(file);
  } catch {
    throw new Error(/\.(heic|heif)$/i.test(file.name) || /hei[cf]/i.test(file.type)
      ? 'this browser cannot read HEIC pictures; open the admin page in Safari or export the photo as JPEG'
      : 'the file is not a picture this browser can read');
  }
  try {
    const size = fitSize(bitmap.width, bitmap.height, MAX_DISPLAY_SIDE);
    const big = draw(bitmap, size.w, size.h);
    const display = await jpeg(big, DISPLAY_QUALITY);
    const small = fitSize(size.w, size.h, MAX_THUMB_SIDE);
    const thumb = await jpeg(draw(big, small.w, small.h), THUMB_QUALITY);

    const info = readJpeg(display);
    if (!info || info.width !== size.w || info.height !== size.h || info.exif || readJpeg(thumb)?.exif !== false) {
      throw new Error('the browser made an unexpected JPEG file');
    }
    if (display.byteLength > MAX_PHOTO_BYTES) throw new Error(`the resized photo is ${(display.byteLength / 1024 / 1024).toFixed(1)} MB, too large`);
    return { display, thumb, w: size.w, h: size.h, preview: `data:image/jpeg;base64,${toBase64(thumb)}` };
  } finally {
    bitmap.close();
  }
}
