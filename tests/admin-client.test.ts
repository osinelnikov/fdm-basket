import { describe, expect, it } from 'vitest';
import { MAX_BODY_BYTES as SERVER_MAX_BODY_BYTES } from '../functions/_lib/handlers.ts';
import { BOX_SCORES, MATCHES } from './fixtures/data.ts';
import type { BoxScore } from '../src/data/types.ts';
import { normalizeVideo } from '../src/admin/commands.ts';
import { MAX_BODY_BYTES, MAX_PDF_BYTES, bodySize, isAdminState, readOutcome, safeCommitUrl, toBase64, type ApiOutcome } from '../src/admin/api.ts';
import { MIN_UPLOAD_INTERVAL_MS, uploadPhotos, type PhotoToUpload } from '../src/admin/upload.ts';
import { MAX_PHOTO_BYTES } from '../src/gallery/paths.ts';
import { decodeDraft, encodeDraft } from '../src/admin/draft.ts';
import {
  NONE,
  albumLabel,
  albumsNewestFirst,
  formatResult,
  galleryAddChanges,
  galleryDeleteChanges,
  galleryEditChanges,
  gameLabel,
  postponeChanges,
  rescheduleChanges,
  scoreChanges,
  statsChanges,
  videoChanges,
} from '../src/admin/preview.ts';
import { fitSize } from '../src/admin/photos.ts';
import type { Album } from '../src/data/types.ts';
import { summarizeBoxScore } from '../src/admin/stats-check.ts';

const box310 = BOX_SCORES[310];
const match = (game: number) => structuredClone(MATCHES.find((m) => m.game === game)!);
const json = (status: number, body: unknown) => readOutcome({ type: 'basic', status, contentType: 'application/json; charset=utf-8' }, JSON.stringify(body));

describe('answers of the admin API', () => {
  it('treats the redirect to the sign-in page as an expired session', () => {
    expect(readOutcome({ type: 'opaqueredirect', status: 0, contentType: null }, '')).toEqual({ kind: 'expired' });
    expect(readOutcome({ type: 'basic', status: 0, contentType: null }, '')).toEqual({ kind: 'expired' });
  });

  it('treats 401 and a page that is not JSON as an expired session', () => {
    expect(json(401, { error: 'not signed in' })).toEqual({ kind: 'expired' });
    expect(readOutcome({ type: 'basic', status: 200, contentType: 'text/html' }, '<html>Sign in</html>')).toEqual({ kind: 'expired' });
    expect(readOutcome({ type: 'basic', status: 200, contentType: 'application/json' }, '<html>')).toEqual({ kind: 'expired' });
  });

  it('keeps a server failure that is not JSON an error, not an expired session', () => {
    expect(readOutcome({ type: 'basic', status: 502, contentType: 'text/html' }, 'Bad gateway')).toMatchObject({ kind: 'error', status: 502 });
  });

  it('reads a saved change and an unchanged one', () => {
    expect(json(200, { saved: true, message: 'admin: 315 video', commitUrl: 'https://github.com/o/r/commit/abc' })).toEqual({
      kind: 'ok',
      body: { saved: true, message: 'admin: 315 video', commitUrl: 'https://github.com/o/r/commit/abc' },
    });
    expect(json(200, { saved: false })).toEqual({ kind: 'ok', body: { saved: false } });
  });

  it('lists the violations of a rejected change (422 and unknown game 404)', () => {
    expect(json(422, { violations: ['game 315: a', 'game 315: b'] })).toEqual({ kind: 'violations', status: 422, violations: ['game 315: a', 'game 315: b'] });
    expect(json(404, { violations: ['game 999: no such game'] })).toMatchObject({ kind: 'violations', status: 404 });
  });

  it('turns the other failures into clear messages', () => {
    expect(json(409, { error: 'the data changed meanwhile; reload and try again' })).toMatchObject({ kind: 'error', message: expect.stringContaining('changed meanwhile') });
    expect(json(413, { error: 'too large' })).toMatchObject({ kind: 'error', message: expect.stringContaining('at most 1.4 MB') });
    expect(json(400, { error: 'invalid request: game: missing' })).toMatchObject({ kind: 'error', message: expect.stringContaining('game: missing') });
    expect(json(502, { error: 'storage error' })).toMatchObject({ kind: 'error', message: expect.stringContaining('nothing was changed') });
    expect(json(503, { error: 'the admin area is not configured' })).toMatchObject({ kind: 'error', message: expect.stringContaining('not configured') });
  });

  it('tells how long to wait when GitHub asks to slow down', () => {
    const slowDown = (retryAfter?: unknown) => json(429, { error: 'GitHub asks to slow down', retryAfter });
    expect(slowDown(42)).toEqual({
      kind: 'error',
      status: 429,
      message: 'GitHub asks to slow down. Wait about 42 seconds, then press Save again; photos already uploaded will not be sent again.',
    });
    expect(slowDown(1)).toMatchObject({ message: expect.stringContaining('Wait about 1 second,') });
    expect(slowDown(60)).toMatchObject({ message: expect.stringContaining('Wait about 1 minute,') });
    expect(slowDown(61)).toMatchObject({ message: expect.stringContaining('Wait about 2 minutes,') });
    expect(slowDown()).toMatchObject({ message: expect.stringContaining('Wait about 1 minute,') });
    expect(slowDown('soon')).toMatchObject({ message: expect.stringContaining('Wait about 1 minute,') });
    expect(readOutcome({ type: 'basic', status: 429, contentType: 'text/html' }, 'Too many requests')).toMatchObject({ kind: 'error', status: 429, message: expect.stringContaining('Wait about 1 minute,') });
  });

  it('shows only GitHub links as the commit link', () => {
    expect(safeCommitUrl('https://github.com/o/r/commit/abc')).toBe('https://github.com/o/r/commit/abc');
    for (const bad of [null, '', 'javascript:alert(1)', 'https://evil.example/github.com', 'https://github.com/a b']) expect(safeCommitUrl(bad)).toBeUndefined();
  });
});

describe('state of the admin API', () => {
  const state = { email: 'a@b.c', today: '2026-11-12', version: '1', matches: [], standings: {}, boxScoreGames: [], statsPaths: [], gallery: { albums: [] }, photoFiles: [] };

  it('needs the gallery and its files', () => {
    expect(isAdminState(state)).toBe(true);
    expect(isAdminState({ ...state, gallery: undefined })).toBe(false);
    expect(isAdminState({ ...state, gallery: {} })).toBe(false);
    expect(isAdminState({ ...state, photoFiles: undefined })).toBe(false);
  });
});

describe('request size', () => {
  it('fits the largest accepted photo file into one request', () => {
    expect(bodySize(JSON.stringify({ data: toBase64(new Uint8Array(MAX_PHOTO_BYTES)) }))).toBeLessThanOrEqual(SERVER_MAX_BODY_BYTES);
  });

  it('uses the limit of the server', () => {
    expect(MAX_BODY_BYTES).toBe(SERVER_MAX_BODY_BYTES);
  });

  it('fits the largest accepted PDF with a box score into one request', () => {
    const base64 = 4 * Math.ceil(MAX_PDF_BYTES / 3);
    const body = bodySize(JSON.stringify({ game: 310, pdf: '', boxScore: box310, comment: 'x'.repeat(2000) }));
    expect(base64 + body).toBeLessThan(MAX_BODY_BYTES);
  });

  it('encodes bytes as base64 across chunk boundaries', () => {
    const bytes = Uint8Array.from({ length: 100_001 }, (_, i) => (i * 7919) % 256);
    expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    expect(toBase64(new Uint8Array())).toBe('');
  });
});

describe('draft kept while signing in again', () => {
  it('comes back as it was stored', () => {
    const draft = { action: 'score' as const, values: { game: '315', home: '35', p4h: '', removeBoxScore: true, comment: 'typo' } };
    expect(decodeDraft(encodeDraft(draft))).toEqual(draft);
    const edit = { action: 'galleryEdit' as const, values: { album: '2026-11-30-derby', order: 'bbbbbbbbbb,aaaaaaaaaa', remove: '', cover: 'aaaaaaaaaa' } };
    expect(decodeDraft(encodeDraft(edit))).toEqual(edit);
  });

  it('is ignored when missing or damaged', () => {
    for (const text of [null, '', '{', '[]', '{"v":1,"action":"delete","values":{}}', '{"v":2,"action":"score","values":{}}', '{"v":1,"action":"score","values":{"a":1}}', '{"v":1,"action":"score","values":null}']) {
      expect(decodeDraft(text)).toBeUndefined();
    }
  });
});

describe('preview of changes', () => {
  it('shows a score before and after, and the box score that goes with a confirmed change', () => {
    const m = match(310);
    expect(formatResult(m.result)).toBe('72–57 (16–13, 23–15, 19–13, 14–16)');
    expect(formatResult(undefined)).toBe(NONE);
    expect(scoreChanges(m, { home: 72, away: 57 }, true, false)).toEqual([{ label: 'Score', before: '72–57 (16–13, 23–15, 19–13, 14–16)', after: '72–57' }]);
    expect(scoreChanges(m, { home: 70, away: 57 }, true, true)).toEqual([
      { label: 'Score', before: '72–57 (16–13, 23–15, 19–13, 14–16)', after: '70–57' },
      { label: 'Box score', before: 'published', after: NONE },
    ]);
    expect(scoreChanges(m, m.result!, true, false)).toEqual([]);
  });

  it('shows the video as it will be saved, without the tracking parameter', () => {
    const m = match(315);
    const video = normalizeVideo(' https://youtu.be/NEW?si=abc ');
    expect(video).toBe('https://youtu.be/NEW');
    expect(videoChanges(m, video)).toEqual([{ label: 'Video', before: 'https://youtu.be/IpiUVfIJ5z4', after: 'https://youtu.be/NEW' }]);
    expect(videoChanges(m, 'https://youtu.be/IpiUVfIJ5z4')).toEqual([]);
  });

  it('always shows the PDF line of an upload, and the box score that changes with it', () => {
    expect(statsChanges(match(315), false, true, 51_200)).toEqual([
      { label: 'Statistics PDF', before: NONE, after: '/stats/315.pdf (50 KB)' },
      { label: 'Box score', before: NONE, after: 'read from the PDF' },
    ]);
    expect(statsChanges(match(310), true, false, 51_200)).toEqual([
      { label: 'Statistics PDF', before: '/stats/310.pdf', after: 'replaced (50 KB)' },
      { label: 'Box score', before: 'published', after: NONE },
    ]);
  });

  it('shows postponing, removing the mark and rescheduling', () => {
    expect(postponeChanges(match(321), true)).toEqual([{ label: 'Status', before: 'scheduled', after: 'postponed, date to be fixed' }]);
    expect(postponeChanges(match(317), false)).toEqual([{ label: 'Status', before: 'postponed, date to be fixed', after: 'scheduled' }]);
    expect(rescheduleChanges(match(319), '2026-11-26', '21:30', 'valdera')).toEqual([
      { label: 'Status', before: 'postponed, date to be fixed', after: 'scheduled' },
      { label: 'Date', before: 'Thu, 12 Nov 2026', after: 'Thu, 26 Nov 2026' },
    ]);
    expect(rescheduleChanges(match(319), '2026-11-12', '20:00', 'fdm').map((c) => c.label)).toEqual(['Status', 'Time', 'Venue']);
  });

  it('names a game with its teams, date and time', () => {
    expect(gameLabel(match(321))).toBe('321 · La Perla – FDM A · Mon, 16 Nov 2026 21:30');
  });
});

describe('box score read from a PDF', () => {
  const box = box310 as BoxScore;

  it('fits the game it belongs to', () => {
    const summary = summarizeBoxScore(box, match(310));
    expect(summary.problem).toBeUndefined();
    expect(summary.totals).toEqual([72, 57]);
    expect(summary.periods).toEqual([[16, 23, 19, 14], [13, 15, 13, 16]]);
    expect(summary.scorers[0]).toHaveLength(3);
    expect(summary.scorers[0][0].pts).toBeGreaterThanOrEqual(summary.scorers[0][1].pts);
  });

  it('does not fit another game', () => {
    const summary = summarizeBoxScore(box, match(315));
    expect(summary.otherGame).toBe(true);
    expect(summary.problem).toBe('This PDF is for game 310, not game 315');
  });

  it('does not fit a result with other totals or periods', () => {
    const totals = match(310);
    totals.result = { home: 70, away: 57 };
    expect(summarizeBoxScore(box, totals)).toMatchObject({ otherGame: false, problem: 'The PDF totals 72–57 differ from the game result 70–57' });
    const periods = match(310);
    periods.result!.periods = [[17, 13], [22, 15], [19, 13], [14, 16]];
    expect(summarizeBoxScore(box, periods).problem).toMatch(/period scores differ/);
  });
});

describe('photo sizes', () => {
  it('fits the longer side into the limit, keeping the proportions, and never enlarges', () => {
    expect(fitSize(4000, 3000, 1600)).toEqual({ w: 1600, h: 1200 });
    expect(fitSize(3024, 4032, 1600)).toEqual({ w: 1200, h: 1600 });
    expect(fitSize(1600, 1067, 480)).toEqual({ w: 480, h: 320 });
    expect(fitSize(800, 600, 1600)).toEqual({ w: 800, h: 600 });
    expect(fitSize(10000, 10, 1600)).toEqual({ w: 1600, h: 2 });
    expect(fitSize(100000, 1, 1600)).toEqual({ w: 1600, h: 1 });
  });
});

describe('preview of gallery changes', () => {
  const album = (): Album => ({
    id: '2026-11-30-derby',
    title: 'Derby',
    date: '2026-11-30',
    cover: 'aaaaaaaaaa',
    photos: [{ id: 'aaaaaaaaaa', w: 1600, h: 1067 }, { id: 'bbbbbbbbbb', w: 1067, h: 1600 }, { id: 'cccccccccc', w: 1600, h: 900 }],
  });
  const derby = match(402);
  const ids = ['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc'];

  it('names albums newest first with their date and photo count', () => {
    const older = { ...album(), id: '2026-10-01-a', date: '2026-10-01', photos: [album().photos[0]] };
    expect(albumsNewestFirst([older, album()]).map((a) => a.id)).toEqual(['2026-11-30-derby', '2026-10-01-a']);
    expect(albumLabel(album())).toBe('Mon, 30 Nov 2026 · Derby (3 photos)');
    expect(albumLabel(older)).toBe('Thu, 1 Oct 2026 · Derby (1 photo)');
  });

  it('shows a new album with its title, date, game and photos, or the new count of an existing one', () => {
    expect(galleryAddChanges(undefined, 2, { title: 'Derby', date: '2026-11-30', game: derby })).toEqual([
      { label: 'Album', before: NONE, after: 'Derby' },
      { label: 'Date', before: NONE, after: 'Mon, 30 Nov 2026' },
      { label: 'Game', before: NONE, after: gameLabel(derby) },
      { label: 'Photos', before: NONE, after: '2 photos' },
    ]);
    expect(galleryAddChanges(album(), 1)).toEqual([{ label: 'Photos', before: '3 photos', after: '4 photos' }]);
  });

  it('shows only what an edit changes', () => {
    const same = { title: 'Derby', date: '2026-11-30', game: undefined, order: ids, removed: 0 };
    expect(galleryEditChanges(album(), undefined, same)).toEqual([]);
    expect(galleryEditChanges(album(), undefined, { ...same, order: ['cccccccccc', 'aaaaaaaaaa', 'bbbbbbbbbb'], cover: 'aaaaaaaaaa' })).toEqual([
      { label: 'Order', before: 'as published', after: 'changed' },
    ]);
    // Without a cover chosen the first photo becomes the cover, as the server does it.
    expect(galleryEditChanges(album(), undefined, { ...same, order: ['cccccccccc', 'aaaaaaaaaa', 'bbbbbbbbbb'] })).toContainEqual({ label: 'Cover', before: 'photo 1', after: 'photo 1' });
    expect(galleryEditChanges(album(), derby, { ...same, title: ' Derby A–B ', order: ['bbbbbbbbbb', 'cccccccccc'], removed: 1 })).toEqual([
      { label: 'Title', before: 'Derby', after: 'Derby A–B' },
      { label: 'Game', before: gameLabel(derby), after: NONE },
      { label: 'Photos', before: '3 photos', after: '2 photos (1 removed)' },
      { label: 'Cover', before: 'photo 1 (removed)', after: 'photo 1' },
    ]);
    expect(galleryEditChanges(album(), undefined, { ...same, cover: 'cccccccccc' })).toEqual([{ label: 'Cover', before: 'photo 1', after: 'photo 3' }]);
  });

  it('shows the album and its game going away on deletion', () => {
    expect(galleryDeleteChanges(album(), derby)).toEqual([
      { label: 'Album', before: 'Derby (3 photos)', after: NONE },
      { label: 'Game', before: gameLabel(derby), after: NONE },
    ]);
  });
});

describe('uploading photos', () => {
  /** A photo whose files are one byte each: n for the display file, n + 100 for the thumbnail. */
  const photo = (n: number): PhotoToUpload => ({
    name: `p${n}.jpg`,
    display: new Uint8Array([n]),
    thumb: new Uint8Array([n + 100]),
    displaySha: `sha-${n}`,
    thumbSha: `sha-${n + 100}`,
    w: 1600,
    h: 1067,
  });
  const blob = (byte: number) => byte.toString(16).padStart(2, '0').repeat(20);
  const stored = (byte: number): ApiOutcome<{ blob: string }> => ({ kind: 'ok', body: { blob: blob(byte) } });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  /** Records the uploads, the waits and the progress; every upload succeeds unless `answer` says otherwise. */
  function harness(answer: (byte: number) => ApiOutcome<{ blob: string }> = stored) {
    const events: string[] = [];
    const progress: string[] = [];
    const deps = {
      upload: async (bytes: Uint8Array) => {
        events.push(`upload ${bytes[0]}`);
        return answer(bytes[0]);
      },
      wait: async (ms: number) => {
        events.push(`wait ${ms}`);
      },
      progress: (text: string) => progress.push(text),
      stored: new Map<string, string>(),
    };
    return { events, progress, deps };
  }

  it('sends every file in order and publishes the ids the store answered', async () => {
    const { events, progress, deps } = harness();
    expect(await uploadPhotos([photo(1), photo(2)], deps)).toEqual({
      kind: 'ok',
      payload: { photos: [{ display: blob(1), thumb: blob(101), w: 1600, h: 1067 }, { display: blob(2), thumb: blob(102), w: 1600, h: 1067 }] },
    });
    expect(events.filter((e) => e.startsWith('upload'))).toEqual(['upload 1', 'upload 101', 'upload 2', 'upload 102']);
    expect(progress).toEqual(['Uploading photo 1 of 2…', 'Uploading photo 2 of 2…', 'Publishing…']);
  });

  it('starts one file at a time, the next only once a second has passed since the previous one started', async () => {
    const { events, deps } = harness();
    const pauses: (() => void)[] = [];
    deps.wait = (ms: number) => {
      events.push(`wait ${ms}`);
      return new Promise<void>((resolve) => pauses.push(resolve));
    };
    let finished = false;
    const run = uploadPhotos([photo(1), photo(2)], deps).then((outcome) => {
      finished = true;
      return outcome;
    });
    await flush();
    expect(events).toEqual([`wait ${MIN_UPLOAD_INTERVAL_MS}`, 'upload 1']);
    pauses[0]();
    await flush();
    expect(events).toEqual([`wait ${MIN_UPLOAD_INTERVAL_MS}`, 'upload 1', `wait ${MIN_UPLOAD_INTERVAL_MS}`, 'upload 101']);
    pauses[1]();
    await flush();
    expect(events.slice(4)).toEqual([`wait ${MIN_UPLOAD_INTERVAL_MS}`, 'upload 2']);
    expect(finished).toBe(false);
    pauses[2]();
    await flush();
    // The pause after the last file is not waited for.
    expect(events.slice(6)).toEqual([`wait ${MIN_UPLOAD_INTERVAL_MS}`, 'upload 102']);
    expect(finished).toBe(true);
    expect((await run).kind).toBe('ok');
    expect(MIN_UPLOAD_INTERVAL_MS).toBeGreaterThanOrEqual(1000);
  });

  it('stops at the first file that cannot be stored, and sends only the missing files when tried again', async () => {
    const first = harness((byte) => (byte === 2 ? { kind: 'error', status: 429, message: 'GitHub asks to slow down.' } : stored(byte)));
    expect(await uploadPhotos([photo(1), photo(2), photo(3)], first.deps)).toEqual({ kind: 'error', message: 'Photo p2.jpg could not be uploaded. GitHub asks to slow down.' });
    expect(first.events.filter((e) => e.startsWith('upload'))).toEqual(['upload 1', 'upload 101', 'upload 2']);
    expect([...first.deps.stored]).toEqual([['sha-1', blob(1)], ['sha-101', blob(101)]]);

    const again = harness();
    again.deps.stored = first.deps.stored;
    const outcome = await uploadPhotos([photo(1), photo(2), photo(3)], again.deps);
    expect(again.events.filter((e) => e.startsWith('upload'))).toEqual(['upload 2', 'upload 102', 'upload 3', 'upload 103']);
    expect(again.events.filter((e) => e.startsWith('wait'))).toHaveLength(4);
    expect(outcome).toMatchObject({ kind: 'ok', payload: { photos: [{ display: blob(1), thumb: blob(101) }, { display: blob(2), thumb: blob(102) }, { display: blob(3), thumb: blob(103) }] } });
  });

  it('stops at an expired session and at refused content', async () => {
    const expired = harness(() => ({ kind: 'expired' }));
    expect(await uploadPhotos([photo(1), photo(2)], expired.deps)).toEqual({ kind: 'expired' });
    expect(expired.events.filter((e) => e.startsWith('upload'))).toEqual(['upload 1']);
    const refused = harness(() => ({ kind: 'violations', status: 422, violations: ['a', 'b'] }));
    expect(await uploadPhotos([photo(1)], refused.deps)).toEqual({ kind: 'error', message: 'Photo p1.jpg could not be uploaded. a; b' });
    expect(refused.progress).not.toContain('Publishing…');
  });
});
