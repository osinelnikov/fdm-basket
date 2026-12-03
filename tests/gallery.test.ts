import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MATCHES } from '../src/data/fixtures.ts';
import type { Gallery } from '../src/data/types.ts';
import { validateGallery, validatePhotoFiles } from '../src/data/validate.ts';
import { photoUrl } from '../src/gallery/paths.ts';

// Checks of the live gallery as published: src/data/gallery.json and the files under public/photos.
// A failure stops the build, so a broken gallery is never published.

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const PHOTOS = join(PUBLIC, 'photos');
const GALLERY = JSON.parse(readFileSync(new URL('../src/data/gallery.json', import.meta.url), 'utf8')) as Gallery;

/** Every file under public/photos as a site address, e.g. /photos/<album>/<photo>.jpg. */
function publishedFiles(dir = PHOTOS): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? publishedFiles(path) : ['/' + relative(PUBLIC, path).split(sep).join('/')];
  });
}

const read = (url: string) => new Uint8Array(readFileSync(join(PUBLIC, url.slice(1))));

const photos = GALLERY.albums.flatMap((album) => album.photos.map((photo) => ({ album: album.id, photo })));

describe('published gallery', () => {
  it('satisfies the data rules, with every file present and none left over', () => {
    expect(validateGallery(GALLERY, { matches: MATCHES, files: publishedFiles() })).toEqual([]);
  });

  it.each(photos.map(({ album, photo }) => [photoUrl(album, photo.id, 'display'), album, photo] as const))(
    '%s is a JPEG of the recorded size without Exif, with its thumbnail',
    (url, album, photo) => {
      expect(validatePhotoFiles(album, photo, read(url), read(photoUrl(album, photo.id, 'thumb')))).toEqual([]);
    },
  );
});
