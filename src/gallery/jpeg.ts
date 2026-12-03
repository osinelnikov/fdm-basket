/** What the published gallery rules need to know about a JPEG file, read from its markers without decoding the image. */
export interface JpegInfo {
  width: number;
  height: number;
  /** Whether the file carries an Exif segment (APP1), which may hold the camera position. */
  exif: boolean;
}

/** Start-of-frame markers: every SOFn except DHT (C4), JPG (C8) and DAC (CC). */
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

const EXIF = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"

/**
 * Size and Exif presence of a JPEG, read from the segments before the image data;
 * undefined when the bytes are not a JPEG with one frame header before its image data.
 */
export function readJpeg(bytes: Uint8Array): JpegInfo | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  let exif = false;
  let frame: { width: number; height: number } | undefined;
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return undefined;
    // Any number of 0xFF fill bytes may precede a marker.
    while (bytes[i] === 0xff) i++;
    const marker = bytes[i++];
    if (marker === undefined) return undefined;
    // Standalone markers have no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    // Image data follows: every header segment has been seen.
    if (marker === 0xda) return frame && { ...frame, exif };
    if (marker === 0xd9) return undefined;
    if (i + 2 > bytes.length) return undefined;
    const length = (bytes[i] << 8) | bytes[i + 1];
    if (length < 2 || i + length > bytes.length) return undefined;
    if (marker === 0xe1 && length >= 2 + EXIF.length && EXIF.every((b, k) => bytes[i + 2 + k] === b)) exif = true;
    if (isFrame(marker)) {
      if (length < 7 || frame) return undefined;
      frame = { height: (bytes[i + 3] << 8) | bytes[i + 4], width: (bytes[i + 5] << 8) | bytes[i + 6] };
    }
    i += length;
  }
  return undefined;
}
