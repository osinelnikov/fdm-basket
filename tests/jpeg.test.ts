import { describe, expect, it } from 'vitest';
import { readJpeg } from '../src/gallery/jpeg.ts';

/** A JPEG header built from segments: [marker, payload]; image data is a stub after SOS. */
function jpeg(segments: [number, number[]][], { sos = true } = {}): Uint8Array {
  const out = [0xff, 0xd8];
  for (const [marker, payload] of segments) {
    const length = payload.length + 2;
    out.push(0xff, marker, length >> 8, length & 0xff, ...payload);
  }
  if (sos) out.push(0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9);
  return new Uint8Array(out);
}

const APP0 = [0xe0, [0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]] as [number, number[]];
const APP1_EXIF = [0xe1, [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d]] as [number, number[]];
const APP1_XMP = [0xe1, [0x68, 0x74, 0x74, 0x70, 0x3a, 0x2f]] as [number, number[]];
/** Baseline frame header: precision 8, height, width, one component. */
const sof = (marker: number, width: number, height: number) =>
  [marker, [0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x01, 0x01, 0x11, 0x00]] as [number, number[]];

describe('readJpeg', () => {
  it('reads the size of a baseline and of a progressive JPEG', () => {
    expect(readJpeg(jpeg([APP0, sof(0xc0, 1600, 1067)]))).toEqual({ width: 1600, height: 1067, exif: false });
    expect(readJpeg(jpeg([APP0, sof(0xc2, 480, 720)]))).toEqual({ width: 480, height: 720, exif: false });
  });

  it('reports an Exif segment before or after the frame header', () => {
    expect(readJpeg(jpeg([APP1_EXIF, sof(0xc0, 10, 20)]))?.exif).toBe(true);
    expect(readJpeg(jpeg([sof(0xc0, 10, 20), APP1_EXIF]))?.exif).toBe(true);
  });

  it('does not take another APP1 segment (XMP) for Exif', () => {
    expect(readJpeg(jpeg([APP1_XMP, sof(0xc0, 10, 20)]))?.exif).toBe(false);
  });

  it('skips fill bytes and a Huffman table, which is not a frame header', () => {
    const bytes = jpeg([[0xc4, [0x00, 0x01, 0x02]], sof(0xc0, 30, 40)]);
    const withFill = new Uint8Array([...bytes.subarray(0, 2), 0xff, 0xff, ...bytes.subarray(2)]);
    expect(readJpeg(withFill)).toEqual({ width: 30, height: 40, exif: false });
  });

  it('rejects bytes that are not a complete JPEG header', () => {
    expect(readJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeUndefined(); // PNG
    expect(readJpeg(jpeg([APP0]))).toBeUndefined(); // no frame header before the image data
    expect(readJpeg(jpeg([APP0, sof(0xc0, 10, 20)], { sos: false }))).toBeUndefined(); // cut off before the image data
    expect(readJpeg(jpeg([sof(0xc0, 10, 20), sof(0xc0, 10, 20)]))).toBeUndefined(); // two frames
    const truncated = jpeg([APP0, sof(0xc0, 10, 20)]).subarray(0, 12);
    expect(readJpeg(truncated)).toBeUndefined();
  });
});
