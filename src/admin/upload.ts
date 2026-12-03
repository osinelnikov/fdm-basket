import type { ApiOutcome } from './api.ts';
import type { UploadOutcome } from './ui/shell.ts';

/**
 * Sends the files of chosen photos to the store one at a time, ahead of the command that publishes them.
 * GitHub allows at most about 80 new files a minute and 500 an hour, so a file starts no sooner than a second
 * after the previous one. Every file stored is remembered by the git id of its content, so a Save pressed again
 * after a failure sends only the files still missing.
 */

/** Least time between the starts of two uploads: at most 60 files a minute. */
export const MIN_UPLOAD_INTERVAL_MS = 1000;

/** A photo ready to be sent: its two files and the git ids of their content. */
export interface PhotoToUpload {
  /** Name of the chosen file, for messages. */
  name: string;
  display: Uint8Array;
  thumb: Uint8Array;
  displaySha: string;
  thumbSha: string;
  /** Size of the display file. */
  w: number;
  h: number;
}

export interface UploadDeps {
  /** Stores one file and answers its id. */
  upload: (bytes: Uint8Array) => Promise<ApiOutcome<{ blob: string }>>;
  wait: (ms: number) => Promise<void>;
  progress: (text: string) => void;
  /** Ids the store answered for content sent before, by the git id of that content; filled as files are stored. */
  stored: Map<string, string>;
}

/** Sends every file not stored yet, in the order chosen; stops at the first one that cannot be stored. */
export async function uploadPhotos(photos: readonly PhotoToUpload[], deps: UploadDeps): Promise<UploadOutcome> {
  const { upload, wait, progress, stored } = deps;
  const out: { display: string; thumb: string; w: number; h: number }[] = [];
  /** Ends a second after the latest upload started. */
  let pause: Promise<void> | undefined;
  for (const [index, photo] of photos.entries()) {
    progress(`Uploading photo ${index + 1} of ${photos.length}…`);
    const ids: string[] = [];
    for (const [bytes, sha] of [[photo.display, photo.displaySha], [photo.thumb, photo.thumbSha]] as const) {
      const known = stored.get(sha);
      if (known !== undefined) {
        ids.push(known);
        continue;
      }
      await pause;
      pause = wait(MIN_UPLOAD_INTERVAL_MS);
      const outcome = await upload(bytes);
      if (outcome.kind === 'expired') return { kind: 'expired' };
      if (outcome.kind !== 'ok') {
        const reason = outcome.kind === 'error' ? outcome.message : outcome.violations.join('; ');
        return { kind: 'error', message: `Photo ${photo.name} could not be uploaded. ${reason}` };
      }
      stored.set(sha, outcome.body.blob);
      ids.push(outcome.body.blob);
    }
    out.push({ display: ids[0], thumb: ids[1], w: photo.w, h: photo.h });
  }
  progress('Publishing…');
  return { kind: 'ok', payload: { photos: out } };
}
