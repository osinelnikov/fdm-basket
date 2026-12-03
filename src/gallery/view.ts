import type { Album, Gallery, Match } from '../data/types.ts';
import { MESSAGES, teamName, type Lang } from '../i18n/index.ts';
import { esc, formatDate } from '../ui/format.ts';
import { ALBUM_ID, PHOTO_ID, photoUrl } from './paths.ts';

/** What the gallery page shows, as named by its address fragment; every function here is pure. */
export interface GalleryRoute {
  album?: string;
  photo?: string;
}

/** "#<album>" names an album, "#<album>/<photo>" a photo in it; anything else is the list of albums. */
export function parseGalleryHash(hash: string): GalleryRoute {
  const [album, photo, ...rest] = hash.replace(/^#/, '').split('/');
  if (!album || rest.length > 0 || !ALBUM_ID.test(album)) return {};
  if (photo === undefined) return { album };
  return PHOTO_ID.test(photo) ? { album, photo } : { album };
}

/** The address fragment of an album or of a photo in it; empty for the list of albums. */
export const galleryHash = (album?: string, photo?: string): string => (album ? `#${album}${photo ? `/${photo}` : ''}` : '');

/**
 * The address with its ?lang= changed to the page's language when it names another one, e.g. an entry of the history
 * from before the language was switched; undefined when it names the page's language or none. Path, other
 * parameters and fragment stay.
 */
export function addressInLang(href: string, lang: Lang): string | undefined {
  const url = new URL(href);
  const named = url.searchParams.get('lang');
  if (named === null || named === lang) return undefined;
  url.searchParams.set('lang', lang);
  return url.href;
}

/** Albums the site shows: those with photos, newest first. */
export const visibleAlbums = (gallery: Gallery): Album[] =>
  gallery.albums
    .filter((a) => a.photos.length > 0)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

const albumDate = (album: Album, lang: Lang) => formatDate(album.date, { day: 'numeric', month: 'long', year: 'numeric' }, MESSAGES[lang].locale);

/** The game an album is of, e.g. "Gara n° 402 · Pall. FDM “B” – Pall. FDM “A”". */
export function albumGame(album: Album, matches: readonly Match[], lang: Lang): string | undefined {
  const match = matches.find((m) => m.album === album.id);
  return match && `${MESSAGES[lang].gameNo(match.game)} · ${teamName(match.home, lang)} – ${teamName(match.away, lang)}`;
}

/** The cards of the albums, each opening its album. */
export function albumCardsHtml(albums: readonly Album[], matches: readonly Match[], lang: Lang): string {
  const t = MESSAGES[lang];
  return albums
    .map((album) => {
      const cover = album.photos.find((p) => p.id === album.cover) ?? album.photos[0];
      const game = albumGame(album, matches, lang);
      return `<a class="album-card" href="${galleryHash(album.id)}">
        <img src="${photoUrl(album.id, cover.id, 'thumb')}" alt="" width="${cover.w}" height="${cover.h}" loading="lazy">
        <span class="album-card-text">
          <b>${esc(album.title)}</b>
          <span>${esc(albumDate(album, lang))} · ${esc(t.galleryPhotoCount(album.photos.length))}</span>
          ${game ? `<span>${esc(game)}</span>` : ''}
        </span>
      </a>`;
    })
    .join('');
}

/** Alternative text of the photo at `index` (from 0). */
export const photoAlt = (album: Album, index: number, lang: Lang): string => MESSAGES[lang].galleryPhotoAlt(album.title, index + 1, album.photos.length);

/** An album: its heading and its thumbnails, each a link that opens its photo and is named by the photo's text. */
export function albumHtml(album: Album, matches: readonly Match[], lang: Lang): string {
  const t = MESSAGES[lang];
  const game = albumGame(album, matches, lang);
  const thumbs = album.photos
    .map(
      (p, i) => `<li><a class="photo-thumb" href="${galleryHash(album.id, p.id)}">
        <img src="${photoUrl(album.id, p.id, 'thumb')}" alt="${esc(photoAlt(album, i, lang))}" width="${p.w}" height="${p.h}" loading="lazy"></a></li>`,
    )
    .join('');
  return `<a class="gallery-back" href="#">${esc(t.galleryAll)}</a>
    <h2 class="album-title">${esc(album.title)}</h2>
    <p class="album-meta">${esc(albumDate(album, lang))} · ${esc(t.galleryPhotoCount(album.photos.length))}${game ? ` · ${esc(game)}` : ''}</p>
    <ul class="photo-grid">${thumbs}</ul>`;
}
