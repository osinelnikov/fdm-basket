import { esc } from '../../ui/format.ts';
import { isCalendarDate } from '../../data/validate.ts';
import { photoIdOf } from '../../gallery/paths.ts';
import { uploadBlob } from '../api.ts';
import { MAX_PHOTOS_PER_ADD } from '../commands.ts';
import { mediaGames } from '../eligible.ts';
import { gitBlobSha } from '../git-sha.ts';
import { albumLabel, albumsNewestFirst, galleryAddChanges } from '../preview.ts';
import { preparePhoto, type PreparedPhoto } from './photos.ts';
import { gameOptions, type ActionSpec, type Plan, type UploadOutcome } from './shell.ts';

/** One chosen file on its way to the gallery. */
interface Item {
  name: string;
  status: 'reading' | 'ready' | 'duplicate' | 'failed';
  photo?: PreparedPhoto;
  /** Photo id the server will give it, from the content of its display file. */
  id?: string;
  error?: string;
}

/** Files sent at the same time. */
const PARALLEL_UPLOADS = 3;

const STATUS: Record<Item['status'], string> = {
  reading: 'preparing…',
  ready: 'ready',
  duplicate: 'already in the album or chosen twice, skipped',
  failed: 'skipped',
};

/** Add photos to an album, or create an album with them. */
export function galleryAddAction(): ActionSpec {
  let body: HTMLElement;
  let items: Item[] = [];
  let fileError: string | undefined;
  /** Identifies the latest choice of files, so a slow earlier one cannot overwrite it. */
  let token = 0;
  const $ = <T extends Element>(selector: string) => body.querySelector<T>(selector);

  /** Photo ids already in the chosen album. */
  let albumPhotos = new Set<string>();

  /** Marks a photo found twice, in the album or in the choice, so that only its first copy is added. */
  function markDuplicates() {
    const seen = new Set(albumPhotos);
    for (const item of items) {
      if (item.status !== 'ready' && item.status !== 'duplicate') continue;
      item.status = seen.has(item.id!) ? 'duplicate' : 'ready';
      seen.add(item.id!);
    }
  }

  function renderList() {
    const list = $<HTMLElement>('#ga-list');
    if (!list) return;
    list.innerHTML = items
      .map((item) => {
        const picture = item.photo ? `<img src="${item.photo.preview}" alt="" width="${item.photo.w}" height="${item.photo.h}">` : '<span class="cp-photo-empty"></span>';
        const status = item.status === 'failed' ? `${STATUS.failed}: ${item.error}` : STATUS[item.status];
        return `<li class="cp-photo is-${item.status}">${picture}<span class="cp-photo-name">${esc(item.name)}</span><span class="cp-photo-status">${esc(status)}</span></li>`;
      })
      .join('');
  }

  async function choose(files: File[], changed: () => void) {
    const mine = ++token;
    fileError = undefined;
    items = [];
    if (files.length > MAX_PHOTOS_PER_ADD) {
      fileError = `${files.length} files are chosen; add at most ${MAX_PHOTOS_PER_ADD} photos at once.`;
    } else {
      items = files.map((file) => ({ name: file.name, status: 'reading' }));
    }
    renderList();
    changed();
    // One after the other: a full-size picture takes a lot of memory while it is drawn.
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      try {
        const photo = await preparePhoto(files[i]);
        if (mine !== token) return;
        item.photo = photo;
        item.id = photoIdOf(await gitBlobSha(photo.display));
        item.status = 'ready';
      } catch (error) {
        if (mine !== token) return;
        item.status = 'failed';
        item.error = error instanceof Error ? error.message : String(error);
      }
      if (mine !== token) return;
      markDuplicates();
      renderList();
      changed();
    }
  }

  /** Sends the display file and thumbnail of every photo, a few at a time, in the order chosen. */
  async function upload(ready: Item[], progress: (text: string) => void): Promise<UploadOutcome> {
    const photos: Record<string, unknown>[] = new Array(ready.length);
    let next = 0;
    let done = 0;
    let stop: UploadOutcome | undefined;
    progress(`Uploading photo 1 of ${ready.length}…`);
    const worker = async () => {
      while (!stop && next < ready.length) {
        const index = next++;
        const { name, photo } = ready[index];
        const ids: string[] = [];
        for (const bytes of [photo!.display, photo!.thumb]) {
          const outcome = await uploadBlob(bytes);
          if (outcome.kind === 'ok') {
            ids.push(outcome.body.blob);
            continue;
          }
          stop ??= outcome.kind === 'expired' ? { kind: 'expired' } : { kind: 'error', message: `Photo ${name} could not be uploaded. ${outcome.kind === 'error' ? outcome.message : outcome.violations.join('; ')}` };
          return;
        }
        photos[index] = { display: ids[0], thumb: ids[1], w: photo!.w, h: photo!.h };
        done++;
        if (!stop) progress(`Uploaded ${done} of ${ready.length} photos…`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_UPLOADS, ready.length) }, worker));
    if (stop) return stop;
    progress('Publishing…');
    return { kind: 'ok', payload: { photos } };
  }

  function syncAlbum(state: Parameters<ActionSpec['plan']>[0]) {
    const albumId = $<HTMLSelectElement>('#ga-album')!.value;
    const album = state.gallery.albums.find((a) => a.id === albumId);
    $<HTMLElement>('#ga-new')!.hidden = album !== undefined;
    albumPhotos = new Set(album?.photos.map((p) => p.id) ?? []);
    markDuplicates();
    renderList();
  }

  return {
    id: 'galleryAdd',
    title: 'Add photos',
    restoreNote: 'Choose the photos again.',
    render(container, state, changed) {
      body = container;
      items = [];
      fileError = undefined;
      token++;
      const albums = albumsNewestFirst(state.gallery.albums);
      const games = mediaGames(state.matches).filter((m) => m.album === undefined);
      body.innerHTML = `<div class="cp-field"><label for="ga-album">Album</label>
          <select id="ga-album" name="album"><option value="">New album…</option>${albums.map((a) => `<option value="${esc(a.id)}">${esc(albumLabel(a))}</option>`).join('')}</select></div>
        <div id="ga-new" class="cp-body">
          <div class="cp-grid2">
            <div class="cp-field"><label for="ga-title">Title</label><input id="ga-title" name="title" maxlength="100" autocomplete="off" placeholder="FDM A – Perignano"></div>
            <div class="cp-field"><label for="ga-date">Date of the photos</label><input id="ga-date" name="date" type="date" max="${esc(state.today)}" value="${esc(state.today)}"></div>
          </div>
          <div class="cp-field"><label for="ga-game">Game <span class="cp-muted">(optional; its card gets a photo icon)</span></label>
            <select id="ga-game" name="game"><option value="">No game</option>${gameOptions(games)}</select></div>
        </div>
        <div class="cp-field"><label for="ga-files">Photos <span class="cp-muted">(at most ${MAX_PHOTOS_PER_ADD} at once; resized to 1600 px, location data removed)</span></label>
          <input id="ga-files" type="file" multiple accept="image/*,.heic,.heif"></div>
        <ul class="cp-photos" id="ga-list"></ul>`;
      const files = $<HTMLInputElement>('#ga-files')!;
      files.addEventListener('change', () => void choose(Array.from(files.files ?? []), changed));
      $<HTMLSelectElement>('#ga-album')!.addEventListener('change', () => {
        syncAlbum(state);
        changed();
      });
      syncAlbum(state);
    },
    prepare(values, state) {
      const select = $<HTMLSelectElement>('#ga-album');
      if (select && typeof values.album === 'string') select.value = values.album;
      if (select) syncAlbum(state);
    },
    plan(state): Plan {
      const plan: Plan = { command: 'gallery-add', changes: [], errors: [] };
      const album = state.gallery.albums.find((a) => a.id === $<HTMLSelectElement>('#ga-album')!.value);
      const title = $<HTMLInputElement>('#ga-title')!.value.trim();
      const date = $<HTMLInputElement>('#ga-date')!.value;
      const game = state.matches.find((m) => m.game === Number($<HTMLSelectElement>('#ga-game')!.value));

      if (!album) {
        if (!title) plan.errors.push('Enter the title of the new album.');
        if (!isCalendarDate(date)) plan.errors.push('Enter the date of the photos.');
        else if (date > state.today) plan.errors.push('The date of the photos cannot be after today.');
      }
      if (fileError) plan.errors.push(fileError);

      const reading = items.filter((i) => i.status === 'reading').length;
      const ready = items.filter((i) => i.status === 'ready');
      const notes: string[] = [];
      if (reading > 0) notes.push(`Preparing photos: ${items.length - reading} of ${items.length} done…`);
      else if (items.length === 0 && !fileError) notes.push('Choose the photos to add.');
      const duplicates = items.filter((i) => i.status === 'duplicate').length;
      if (duplicates > 0) notes.push(`${duplicates} photo${duplicates === 1 ? ' is' : 's are'} already in the album or chosen twice and will be skipped.`);
      for (const failed of items.filter((i) => i.status === 'failed')) notes.push(`${failed.name}: ${failed.error}; it will be skipped.`);
      if (reading === 0 && items.length > 0 && ready.length === 0) plan.errors.push('None of the chosen files can be added.');
      plan.notes = notes;

      plan.changes = ready.length > 0 || !album ? galleryAddChanges(album, ready.length, album ? undefined : { title, date, game }) : [];
      if (reading > 0 || ready.length === 0) return plan;

      plan.payload = () => (album ? { album: album.id } : { newAlbum: { title, date, ...(game ? { game: game.game } : {}) } });
      plan.upload = (progress) => upload(ready, progress);
      return plan;
    },
  };
}
