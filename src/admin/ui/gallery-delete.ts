import { esc } from '../../ui/format.ts';
import type { AdminState } from '../api.ts';
import { albumLabel, albumsNewestFirst, galleryDeleteChanges } from '../preview.ts';
import type { ActionSpec, Plan } from './shell.ts';

/** Delete an album with all its photos. */
export function galleryDeleteAction(): ActionSpec {
  let body: HTMLElement;
  const $ = <T extends Element>(selector: string) => body.querySelector<T>(selector);
  const selectedAlbum = (state: AdminState) => state.gallery.albums.find((a) => a.id === $<HTMLSelectElement>('#gd-album')?.value);

  return {
    id: 'galleryDelete',
    title: 'Delete album',
    render(container, state) {
      body = container;
      const albums = albumsNewestFirst(state.gallery.albums);
      if (albums.length === 0) {
        body.innerHTML = '<p>There are no albums.</p>';
        return;
      }
      body.innerHTML = `<div class="cp-field"><label for="gd-album">Album</label>
          <select id="gd-album" name="album">${albums.map((a) => `<option value="${esc(a.id)}">${esc(albumLabel(a))}</option>`).join('')}</select></div>
        <label class="cp-checkbox"><input type="checkbox" name="confirm"> <span id="gd-confirm"></span></label>`;
    },
    prepare(values) {
      const select = $<HTMLSelectElement>('#gd-album');
      if (select && typeof values.album === 'string') select.value = values.album;
    },
    plan(state): Plan {
      const plan: Plan = { command: 'gallery-delete', changes: [], errors: [] };
      const album = selectedAlbum(state);
      if (!album) return plan;
      const count = album.photos.length;
      $('#gd-confirm')!.textContent = `Delete “${album.title}” and its ${count} photo${count === 1 ? '' : 's'} from the site`;
      plan.changes = galleryDeleteChanges(album, state.matches.find((m) => m.album === album.id));
      plan.notes = ['The photos stay in the public history of the repository; removing them from there is a manual step (see the README).'];
      if (!$<HTMLInputElement>('[name="confirm"]')!.checked) plan.errors.push('Tick the box to confirm the deletion.');
      plan.payload = () => ({ album: album.id });
      return plan;
    },
  };
}
