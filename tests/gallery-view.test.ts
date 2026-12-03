import { describe, expect, it } from 'vitest';
import type { Album, Gallery, Match } from '../src/data/types.ts';
import { addressInLang, albumCardsHtml, albumGame, albumHtml, galleryHash, parseGalleryHash, photoAlt, visibleAlbums } from '../src/gallery/view.ts';
import { MATCHES } from './fixtures/data.ts';

const DERBY = '2026-10-21-perignano';
const album = (over: Partial<Album> = {}): Album => ({
  id: DERBY,
  title: 'FDM B – Perignano <live>',
  date: '2026-10-21',
  cover: 'bbbbbbbbbb',
  photos: [{ id: 'aaaaaaaaaa', w: 1600, h: 1067 }, { id: 'bbbbbbbbbb', w: 1067, h: 1600 }],
  ...over,
});
const linked = (): Match[] => MATCHES.map((m) => (m.game === 306 ? { ...m, album: DERBY } : m));

describe('gallery address', () => {
  it('names the albums, an album or a photo in it', () => {
    expect(parseGalleryHash('')).toEqual({});
    expect(parseGalleryHash('#')).toEqual({});
    expect(parseGalleryHash(`#${DERBY}`)).toEqual({ album: DERBY });
    expect(parseGalleryHash(`#${DERBY}/aaaaaaaaaa`)).toEqual({ album: DERBY, photo: 'aaaaaaaaaa' });
  });

  it('puts the page language into an address of the history that names another one, keeping the rest', () => {
    const base = 'https://fdm-basket.pages.dev/gallery/';
    expect(addressInLang(`${base}?lang=it&x=1#${DERBY}/aaaaaaaaaa`, 'en')).toBe(`${base}?lang=en&x=1#${DERBY}/aaaaaaaaaa`);
    expect(addressInLang(`${base}?lang=en#${DERBY}`, 'it')).toBe(`${base}?lang=it#${DERBY}`);
    expect(addressInLang(`${base}?lang=en#${DERBY}`, 'en')).toBeUndefined();
    // Without ?lang= the saved site language decides, and the switch saved the page language.
    expect(addressInLang(`${base}#${DERBY}`, 'it')).toBeUndefined();
  });

  it('ignores what is not an album or photo id, keeping a valid album', () => {
    expect(parseGalleryHash('#box-310')).toEqual({});
    expect(parseGalleryHash('#../etc')).toEqual({});
    expect(parseGalleryHash(`#${DERBY}/AAAA`)).toEqual({ album: DERBY });
    expect(parseGalleryHash(`#${DERBY}/aaaaaaaaaa/x`)).toEqual({});
  });

  it('writes the fragments it reads', () => {
    expect(galleryHash()).toBe('');
    expect(galleryHash(DERBY)).toBe(`#${DERBY}`);
    expect(parseGalleryHash(galleryHash(DERBY, 'aaaaaaaaaa'))).toEqual({ album: DERBY, photo: 'aaaaaaaaaa' });
  });
});

describe('visibleAlbums', () => {
  it('leaves out albums without photos and lists the newest first', () => {
    const gallery: Gallery = {
      albums: [
        album({ id: '2026-10-01-a', date: '2026-10-01' }),
        album({ id: '2026-11-30-empty', date: '2026-11-30', photos: [], cover: undefined }),
        album({ id: '2026-11-02-b', date: '2026-11-02' }),
        album({ id: '2026-11-02-c', date: '2026-11-02' }),
      ],
    };
    expect(visibleAlbums(gallery).map((a) => a.id)).toEqual(['2026-11-02-c', '2026-11-02-b', '2026-10-01-a']);
  });
});

describe('album markup', () => {
  it('shows each album with its cover thumbnail, escaped title, date, count and game', () => {
    const html = albumCardsHtml([album()], linked(), 'it');
    expect(html).toContain(`href="#${DERBY}"`);
    expect(html).toContain(`src="/photos/${DERBY}/bbbbbbbbbb.thumb.jpg"`);
    expect(html).toContain('width="1067" height="1600"');
    expect(html).toContain('FDM B – Perignano &lt;live&gt;');
    expect(html).not.toContain('<live>');
    expect(html).toContain('21 ottobre 2026 · 2 foto');
    expect(html).toContain('Gara n° 306 · Pall. FDM “B” – ASD Perignano');
  });

  it('falls back to the first photo when the cover is missing, and leaves out the game line without a game', () => {
    const html = albumCardsHtml([album({ cover: undefined })], MATCHES, 'en');
    expect(html).toContain(`src="/photos/${DERBY}/aaaaaaaaaa.thumb.jpg"`);
    expect(html).toContain('21 October 2026 · 2 photos');
    expect(albumGame(album(), MATCHES, 'en')).toBeUndefined();
  });

  it('lists the thumbnails in order, each linking to its photo and named by its text', () => {
    const html = albumHtml(album(), linked(), 'en');
    const links = [...html.matchAll(/<a class="photo-thumb" href="([^"]+)">\s*<img src="([^"]+)" alt="([^"]+)" width="(\d+)" height="(\d+)"/g)].map((m) => m.slice(1));
    expect(links).toEqual([
      [`#${DERBY}/aaaaaaaaaa`, `/photos/${DERBY}/aaaaaaaaaa.thumb.jpg`, 'FDM B – Perignano &lt;live&gt; — photo 1 of 2', '1600', '1067'],
      [`#${DERBY}/bbbbbbbbbb`, `/photos/${DERBY}/bbbbbbbbbb.thumb.jpg`, 'FDM B – Perignano &lt;live&gt; — photo 2 of 2', '1067', '1600'],
    ]);
    expect(html).toContain('<a class="gallery-back" href="#">← All albums</a>');
    expect(html).toContain('Game 306 · FDM B – Perignano');
  });

  it('names a photo by album title and place in both languages', () => {
    expect(photoAlt(album(), 0, 'it')).toBe('FDM B – Perignano <live> — foto 1 di 2');
    expect(photoAlt(album(), 1, 'en')).toBe('FDM B – Perignano <live> — photo 2 of 2');
  });
});
