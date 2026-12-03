import galleryData from '../data/gallery.json';
import { MATCHES } from '../data/fixtures.ts';
import type { Album, Gallery } from '../data/types.ts';
import { MESSAGES, type Lang } from '../i18n/index.ts';
import { startPageLang } from '../learn/page-lang.ts';
import { esc } from '../ui/format.ts';
import { applyStaticTexts } from '../ui/i18n-dom.ts';
import { photoUrl } from './paths.ts';
import { addressInLang, albumCardsHtml, albumHtml, galleryHash, parseGalleryHash, photoAlt, visibleAlbums, type GalleryRoute } from './view.ts';

/**
 * The photo gallery page: the albums, one album, and a photo of it in a full-screen view.
 * The address fragment names what is shown (#<album>, #<album>/<photo>), so every view can be linked to.
 */

const ALBUMS = visibleAlbums(galleryData as Gallery);
/** A horizontal move longer than this, in CSS pixels, turns to the next or previous photo. */
const SWIPE = 50;

const content = document.querySelector<HTMLElement>('#gallery')!;
const homeLink = document.querySelector<HTMLAnchorElement>('#gallery-home')!;
const lightbox = document.querySelector<HTMLDialogElement>('#lightbox')!;
const image = document.querySelector<HTMLImageElement>('#lightbox-image')!;
const caption = document.querySelector<HTMLElement>('#lightbox-caption')!;

let lang: Lang = 'en';
/** The album and photo the full-screen view shows, while it is open. */
let open: { album: Album; index: number } | undefined;
/** Whether the open photo was reached from its album on this page, so going back in the history returns to the album. */
let fromAlbum = false;
/** What the address named before the latest change. */
let previous: GalleryRoute = {};
/** The address fragment the page shows now, so the two events a browser may send for one move draw it once. */
let drawnHash = '';

function showPhoto(album: Album, index: number) {
  const photo = album.photos[index];
  open = { album, index };
  image.src = photoUrl(album.id, photo.id, 'display');
  image.width = photo.w;
  image.height = photo.h;
  image.alt = photoAlt(album, index, lang);
  caption.textContent = `${index + 1} / ${album.photos.length}`;
  // The neighbours load meanwhile, so turning the page shows them at once.
  for (const i of [index - 1, index + 1]) {
    const next = album.photos[i];
    if (next) new Image().src = photoUrl(album.id, next.id, 'display');
  }
  if (!lightbox.open) lightbox.showModal();
}

/** Draws what the address names. */
function show() {
  drawnHash = location.hash;
  const route = parseGalleryHash(location.hash);
  const album = route.album ? ALBUMS.find((a) => a.id === route.album) : undefined;
  const t = MESSAGES[lang];

  const before = previous;
  previous = route;
  if (album) {
    content.innerHTML = albumHtml(album, MATCHES, lang);
    const index = route.photo ? album.photos.findIndex((p) => p.id === route.photo) : -1;
    if (index >= 0) {
      if (!open) fromAlbum = before.album === album.id && before.photo === undefined;
      showPhoto(album, index);
      return;
    }
    hide();
    // Back from a photo to its album: the thumbnail of that photo gets the focus.
    if (before.album === album.id && before.photo) content.querySelector<HTMLElement>(`a[href="${galleryHash(album.id, before.photo)}"]`)?.focus();
    return;
  }
  hide();
  const notFound = route.album || location.hash.length > 1 ? `<p class="gallery-note">${esc(t.galleryNotFound)}</p>` : '';
  content.innerHTML = ALBUMS.length
    ? `${notFound}<div class="album-grid">${albumCardsHtml(ALBUMS, MATCHES, lang)}</div>`
    : `${notFound}<p class="gallery-note">${esc(t.galleryEmpty)}</p>`;
}

/** Closes the full-screen view where the address no longer names a photo. */
function hide() {
  open = undefined;
  if (lightbox.open) lightbox.close();
}

/**
 * Closes the full-screen view on request and leaves the address at the album, focused on the photo that was open:
 * back in the history when the photo was opened from the album, otherwise in place of the photo's address.
 */
function close() {
  const was = open;
  if (!was) return;
  if (fromAlbum) {
    history.back();
    return;
  }
  hide();
  previous = { album: was.album.id };
  history.replaceState(null, '', location.pathname + location.search + galleryHash(was.album.id));
  drawnHash = location.hash;
  content.querySelector<HTMLElement>(`a[href="${galleryHash(was.album.id, was.album.photos[was.index].id)}"]`)?.focus();
}

/** Turns to the next (1) or previous (-1) photo, round the album; the address follows without adding to the history. */
function step(by: number) {
  if (!open) return;
  const { album } = open;
  const index = (open.index + by + album.photos.length) % album.photos.length;
  previous = { album: album.id, photo: album.photos[index].id };
  history.replaceState(null, '', location.pathname + location.search + galleryHash(album.id, album.photos[index].id));
  drawnHash = location.hash;
  showPhoto(album, index);
}

/** The area around the photo: the dialog and the figure that fills it. */
const around = (target: EventTarget | null) => target === lightbox || target === image.parentElement;
/** Where the latest press in the full-screen view began, so a drag off the photo is not taken for a click around it. */
let pressedOn: EventTarget | null = null;
lightbox.addEventListener('pointerdown', (e) => {
  pressedOn = e.target;
});
lightbox.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  const stepButton = target?.closest<HTMLElement>('[data-step]');
  if (stepButton) step(Number(stepButton.dataset.step));
  // A click around the photo closes it, like the close button.
  else if ((around(target) && around(pressedOn)) || target?.closest('[data-close]')) close();
});
lightbox.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'ArrowLeft') step(-1);
});
// Escape closes the dialog by itself; the address and the focus still have to follow. The event comes a moment after
// the dialog closed, so one from an earlier close is ignored when a photo is already open again.
lightbox.addEventListener('close', () => {
  if (open && !lightbox.open) close();
});

let swipeFrom: number | undefined;
image.addEventListener('pointerdown', (e) => {
  swipeFrom = e.clientX;
});
image.addEventListener('pointerup', (e) => {
  if (swipeFrom === undefined) return;
  const dx = e.clientX - swipeFrom;
  swipeFrom = undefined;
  if (Math.abs(dx) > SWIPE) step(dx < 0 ? 1 : -1);
});

/**
 * A move in the history or a new address fragment. Back past a switch of language, the entry still names the earlier
 * language: it follows the page, so a reload or a copied link shows what is on screen. Such a step back changes more
 * than the fragment, so the browser reports it as popstate only; a step that changes only the fragment comes as both.
 */
function navigated() {
  const address = addressInLang(location.href, lang);
  if (address) history.replaceState(null, '', address);
  if (location.hash !== drawnHash) show();
}
window.addEventListener('hashchange', navigated);
window.addEventListener('popstate', navigated);

startPageLang(document.querySelector<HTMLElement>('#lang-switch')!, (next) => {
  lang = next;
  const t = MESSAGES[next];
  applyStaticTexts(next, { title: t.galleryTitle, description: t.galleryMetaDescription });
  homeLink.href = `/?lang=${next}`;
  show();
});
