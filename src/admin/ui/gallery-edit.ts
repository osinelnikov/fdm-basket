import { esc } from '../../ui/format.ts';
import type { Album } from '../../data/types.ts';
import { isCalendarDate } from '../../data/validate.ts';
import { photoUrl } from '../../gallery/paths.ts';
import type { AdminState } from '../api.ts';
import type { AlbumWas } from '../commands.ts';
import { mediaGames } from '../eligible.ts';
import { albumLabel, albumsNewestFirst, galleryEditChanges } from '../preview.ts';
import { gameOptions, type ActionSpec, type Plan, type Values } from './shell.ts';

/** Rename, re-date, relink and reorder an album, choose its cover and remove photos. */
export function galleryEditAction(): ActionSpec {
  let body: HTMLElement;
  let changedFn: () => void = () => {};
  /** Every photo of the album in the new order, removed ones included where they were. */
  let order: string[] = [];
  let removed = new Set<string>();
  /** Title, date and game of the album as the fields were filled from, so the server can refuse an edit of a changed album. */
  let was: AlbumWas = { title: '', date: '', game: null };
  const $ = <T extends Element>(selector: string) => body.querySelector<T>(selector);

  const selectedAlbum = (state: AdminState): Album | undefined => state.gallery.albums.find((a) => a.id === $<HTMLSelectElement>('#ge-album')?.value);

  /** Keeps the order and the removed photos in hidden fields, so they come back after signing in again. */
  function store() {
    $<HTMLInputElement>('#ge-order')!.value = order.join(',');
    $<HTMLInputElement>('#ge-remove')!.value = [...removed].join(',');
  }

  function renderList(album: Album) {
    const byId = new Map(album.photos.map((p) => [p.id, p]));
    const cover = $<HTMLInputElement>('input[name="cover"]:checked')?.value ?? album.cover;
    const shown = order.filter((id) => !removed.has(id));
    $<HTMLElement>('#ge-list')!.innerHTML = order
      .map((id) => {
        const photo = byId.get(id)!;
        const gone = removed.has(id);
        const place = gone ? 'removed' : `${shown.indexOf(id) + 1}`;
        return `<li class="cp-photo${gone ? ' is-removed' : ''}">
          <img src="${esc(photoUrl(album.id, id, 'thumb'))}" alt="Photo ${esc(place)}" width="${photo.w}" height="${photo.h}" loading="lazy">
          <span class="cp-photo-name">${esc(place)}</span>
          <span class="cp-photo-tools">
            <button type="button" class="cp-btn small" data-move="-1" data-id="${id}" aria-label="Move photo ${esc(place)} earlier"${gone ? ' disabled' : ''}>←</button>
            <button type="button" class="cp-btn small" data-move="1" data-id="${id}" aria-label="Move photo ${esc(place)} later"${gone ? ' disabled' : ''}>→</button>
          </span>
          <label class="cp-radio"><input type="radio" name="cover" value="${id}"${id === cover ? ' checked' : ''}${gone ? ' disabled' : ''}> Cover</label>
          <label class="cp-checkbox"><input type="checkbox" data-remove="${id}"${gone ? ' checked' : ''}> Remove</label>
        </li>`;
      })
      .join('');
  }

  /** The fields of the chosen album; `values` are those kept before signing in again. */
  function fill(state: AdminState, values?: Values) {
    const album = selectedAlbum(state);
    const fields = $<HTMLElement>('#ge-fields')!;
    if (!album) {
      fields.innerHTML = '';
      return;
    }
    const ids = album.photos.map((p) => p.id);
    const kept = typeof values?.order === 'string' ? values.order.split(',').filter(Boolean) : [];
    order = kept.length === ids.length && kept.every((id) => ids.includes(id)) ? kept : ids;
    const keptRemoved = typeof values?.remove === 'string' ? values.remove.split(',').filter((id) => ids.includes(id)) : [];
    removed = new Set(keptRemoved);

    const linked = state.matches.find((m) => m.album === album.id);
    was = { title: album.title, date: album.date, game: linked?.game ?? null };
    const games = mediaGames(state.matches).filter((m) => m.album === undefined || m.album === album.id);
    fields.innerHTML = `<div class="cp-grid2">
        <div class="cp-field"><label for="ge-title">Title</label><input id="ge-title" name="title" maxlength="100" autocomplete="off" value="${esc(album.title)}"></div>
        <div class="cp-field"><label for="ge-date">Date of the photos</label><input id="ge-date" name="date" type="date" max="${esc(state.today)}" value="${esc(album.date)}"></div>
      </div>
      <div class="cp-field"><label for="ge-game">Game</label><select id="ge-game" name="game"><option value="">No game</option>${gameOptions(games, linked?.game)}</select></div>
      <input type="hidden" id="ge-order" name="order"><input type="hidden" id="ge-remove" name="remove">
      ${album.photos.length ? '<p class="cp-hint">Arrows change the order on the site. Photos added in the last minutes may show no picture until the site is rebuilt.</p>' : '<p class="cp-hint">The album has no photos; it is not shown on the site.</p>'}
      <ul class="cp-photos" id="ge-list"></ul>`;
    store();
    renderList(album);
  }

  return {
    id: 'galleryEdit',
    title: 'Edit album',
    render(container, state, changed) {
      body = container;
      changedFn = changed;
      const albums = albumsNewestFirst(state.gallery.albums);
      if (albums.length === 0) {
        body.innerHTML = '<p>There are no albums yet. Create one with “Add photos”.</p>';
        return;
      }
      body.innerHTML = `<div class="cp-body" id="ge-root"><div class="cp-field"><label for="ge-album">Album</label>
          <select id="ge-album" name="album">${albums.map((a) => `<option value="${esc(a.id)}">${esc(albumLabel(a))}</option>`).join('')}</select></div>
        <div id="ge-fields" class="cp-body"></div></div>`;
      // Listeners go on an element made here: the dialog keeps its body element when it starts afresh.
      const root = $<HTMLElement>('#ge-root')!;
      $<HTMLSelectElement>('#ge-album')!.addEventListener('change', () => {
        fill(state);
        changedFn();
      });
      root.addEventListener('click', (e) => {
        const button = e.target instanceof Element ? e.target.closest<HTMLButtonElement>('[data-move]') : null;
        const album = selectedAlbum(state);
        if (!button || !album) return;
        const shown = order.filter((id) => !removed.has(id));
        const at = shown.indexOf(button.dataset.id!);
        const to = at + Number(button.dataset.move);
        if (at < 0 || to < 0 || to >= shown.length) return;
        [shown[at], shown[to]] = [shown[to], shown[at]];
        // Removed photos keep their slots; the others fill the rest in the new order.
        let k = 0;
        order = order.map((id) => (removed.has(id) ? id : shown[k++]));
        store();
        renderList(album);
        root.querySelector<HTMLButtonElement>(`[data-move="${button.dataset.move}"][data-id="${button.dataset.id}"]`)?.focus();
        changedFn();
      });
      root.addEventListener('change', (e) => {
        const box = e.target instanceof HTMLInputElement && e.target.dataset.remove ? e.target : null;
        const album = selectedAlbum(state);
        if (!box || !album) return;
        if (box.checked) removed.add(box.dataset.remove!);
        else removed.delete(box.dataset.remove!);
        store();
        renderList(album);
        // The list is drawn anew: the focus goes back to the same box, as after a move.
        root.querySelector<HTMLInputElement>(`[data-remove="${box.dataset.remove}"]`)?.focus();
      });
      // A thumbnail not published yet shows an empty frame instead of a broken image (error events do not bubble).
      root.addEventListener('error', (e) => {
        if (e.target instanceof HTMLImageElement) e.target.classList.add('is-missing');
      }, true);
      fill(state);
    },
    prepare(values, state) {
      const select = $<HTMLSelectElement>('#ge-album');
      if (!select || typeof values.album !== 'string') return;
      select.value = values.album;
      fill(state, values);
    },
    plan(state): Plan {
      const plan: Plan = { command: 'gallery-edit', changes: [], errors: [] };
      const album = selectedAlbum(state);
      if (!album) return plan;
      const title = $<HTMLInputElement>('#ge-title')!.value;
      const date = $<HTMLInputElement>('#ge-date')!.value;
      const stays = order.filter((id) => !removed.has(id));
      // An album left without photos loses its game, as the server does it.
      const game = stays.length === 0 ? undefined : state.matches.find((m) => m.game === Number($<HTMLSelectElement>('#ge-game')!.value));
      const chosen = $<HTMLInputElement>('input[name="cover"]:checked')?.value;
      const cover = chosen && stays.includes(chosen) ? chosen : undefined;

      if (!title.trim()) plan.errors.push('Enter the title of the album.');
      if (!isCalendarDate(date)) plan.errors.push('Enter the date of the photos.');
      else if (date > state.today) plan.errors.push('The date of the photos cannot be after today.');

      const notes: string[] = [];
      if (removed.size > 0) notes.push('Removed photos disappear from the site; they stay in the public history of the repository.');
      if (album.cover && removed.has(album.cover) && !cover && stays.length > 0) notes.push('The cover is removed: the first remaining photo becomes the cover.');
      if (album.photos.length > 0 && stays.length === 0) notes.push('An album without photos is not shown on the site and loses its game.');
      plan.notes = notes;

      const linked = state.matches.find((m) => m.album === album.id);
      plan.changes = galleryEditChanges(album, linked, { title, date, game, order: stays, cover, removed: removed.size });
      plan.payload = () => ({
        album: album.id,
        was,
        title: title.trim(),
        date,
        game: game ? game.game : null,
        order: stays,
        remove: album.photos.map((p) => p.id).filter((id) => removed.has(id)),
        ...(cover ? { cover } : {}),
      });
      return plan;
    },
  };
}
