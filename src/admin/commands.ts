import { MONTH_THEMES, TEAMS, VENUES } from '../data/fixtures.ts';
import { serializeGallery, serializeMatches, serializeStandings } from '../data/serialize.ts';
import type { Album, BoxScore, Gallery, GalleryPhoto, Match, MatchResult, Standings, TeamBox, VenueId } from '../data/types.ts';
import { isCalendarDate, validateBoxScore, validateGallery, validateMatches, validateStandings, type DataContext } from '../data/validate.ts';
import { isPhotoUrl, photoIdOf, photoUrl } from '../gallery/paths.ts';
import type { ChangeSet, Snapshot } from './datastore.ts';

/**
 * The owner's actions on the published data. Every command is a pure function of the loaded snapshot:
 * it checks the whole resulting state and either describes the changes, reports that nothing changes,
 * or rejects the request. Storage and transport are not its concern.
 */

export type CommandResult =
  | { kind: 'changed'; changes: ChangeSet; message: string }
  | { kind: 'unchanged' }
  | { kind: 'rejected'; status: 404 | 422; violations: string[] };

interface Common {
  /** Free text added to the commit message. */
  comment?: string;
}

/** Cloudflare Pages accepts files up to 25 MiB. */
export const MAX_STATS_PDF_BYTES = 25 * 1024 * 1024;

const unchanged: CommandResult = { kind: 'unchanged' };
const rejected = (status: 404 | 422, ...violations: string[]): CommandResult => ({ kind: 'rejected', status, violations });
const unknownGame = (game: number) => rejected(404, `game ${game}: no such game`);

const withComment = (message: string, comment?: string) => {
  const text = comment?.trim();
  return text ? `${message}\n\n${text}` : message;
};

const statsPath = (game: number) => `/stats/${game}.pdf`;

const sameMatches = (a: readonly Match[], b: readonly Match[]) => serializeMatches(a) === serializeMatches(b);

function context(snapshot: Snapshot, today: string, pdfGames: number[] = []): DataContext {
  const published = new Set([...snapshot.statsPaths, ...pdfGames.map(statsPath)]);
  return { today, teams: TEAMS, venues: VENUES, monthThemes: MONTH_THEMES, statsExists: (path) => published.has(path) };
}

/** The list with the match of that game replaced; the snapshot's objects are never touched. */
const withMatch = (matches: readonly Match[], updated: Match): Match[] => matches.map((m) => (m.game === updated.game ? updated : m));

/**
 * Checks the resulting schedule and the box scores that remain after the changes,
 * and describes the changes when everything holds.
 */
function conclude(snapshot: Snapshot, today: string, matches: Match[], changes: ChangeSet, message: string, comment?: string): CommandResult {
  const pdfGames = (changes.putStatsPdfs ?? []).map((p) => p.game);
  const violations = validateMatches(matches, context(snapshot, today, pdfGames));
  // A changed result of a game the table already counts must still agree with the table.
  violations.push(...validateStandings(snapshot.standings, matches, TEAMS));

  const boxScores = new Map<number, BoxScore>(Object.entries(snapshot.boxScores).map(([game, box]) => [Number(game), box]));
  for (const game of changes.removeBoxScores ?? []) boxScores.delete(game);
  for (const box of changes.putBoxScores ?? []) boxScores.set(box.game, box);
  for (const box of boxScores.values()) {
    violations.push(...validateBoxScore(box, matches.find((m) => m.game === box.game)));
  }

  if (violations.length > 0) return rejected(422, ...violations);
  return { kind: 'changed', changes: { matches, ...changes }, message: withComment(message, comment) };
}

/** Whether a finished game's result contradicts the box score read from its statistics. */
function contradicts(box: BoxScore, result: MatchResult): boolean {
  if (box.home.totals.pts !== result.home || box.away.totals.pts !== result.away) return true;
  if (!result.periods) return false;
  const periods = (team: TeamBox) => team.periods.map((p) => p.pts).join(',');
  return periods(box.home) !== result.periods.map(([h]) => h).join(',') || periods(box.away) !== result.periods.map(([, a]) => a).join(',');
}

export interface SetScoreInput extends Common {
  game: number;
  result: MatchResult;
  /** Allows a score that contradicts the existing box score by dropping the box score. */
  removeBoxScore?: boolean;
}

/** Adds or corrects the final score of a game that has been played. */
export function setScore(snapshot: Snapshot, input: SetScoreInput, today: string): CommandResult {
  const match = snapshot.matches.find((m) => m.game === input.game);
  if (!match) return unknownGame(input.game);
  if (match.postponed) return rejected(422, `game ${match.game}: is postponed, it has no score`);
  if (match.date > today) return rejected(422, `game ${match.game}: is dated ${match.date}, after today (${today}), it has no score yet`);

  const { home, away, periods } = input.result;
  const result: MatchResult = { home, away };
  if (periods) result.periods = periods.map(([h, a]) => [h, a]);

  const box = snapshot.boxScores[match.game];
  const dropBox = box !== undefined && contradicts(box, result);
  if (dropBox && input.removeBoxScore !== true) {
    return rejected(
      422,
      `game ${match.game}: score ${home}–${away} differs from the box score (${box.home.totals.pts}–${box.away.totals.pts}); confirm to remove the box score`,
    );
  }

  const matches = withMatch(snapshot.matches, { ...match, result });
  if (sameMatches(matches, snapshot.matches)) return unchanged;
  const changes: ChangeSet = dropBox ? { removeBoxScores: [match.game] } : {};
  return conclude(snapshot, today, matches, changes, `admin: ${match.game} score ${home}-${away}`, input.comment);
}

const YOUTUBE_HOSTS = ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be'];

/** Trims the link and drops the `si` tracking parameter of YouTube links; anything else is left as typed. */
export function normalizeVideo(video: string): string {
  const text = video.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return text;
  }
  if (!YOUTUBE_HOSTS.includes(url.hostname) || !url.searchParams.has('si')) return text;
  url.searchParams.delete('si');
  return url.toString();
}

export interface SetVideoInput extends Common {
  game: number;
  video: string;
}

/** Adds or replaces the YouTube recording of a game. */
export function setVideo(snapshot: Snapshot, input: SetVideoInput, today: string): CommandResult {
  const match = snapshot.matches.find((m) => m.game === input.game);
  if (!match) return unknownGame(input.game);

  const video = normalizeVideo(input.video);
  if (match.video === video) return unchanged;
  const matches = withMatch(snapshot.matches, { ...match, video });
  return conclude(snapshot, today, matches, {}, `admin: ${match.game} video`, input.comment);
}

export interface SetStatsInput extends Common {
  game: number;
  pdf: Uint8Array;
  /** Read from the PDF; absent when the PDF could not be read. */
  boxScore?: BoxScore;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

/** Publishes the statistics PDF of a game, with the box score read from it when there is one. */
export function setStats(snapshot: Snapshot, input: SetStatsInput, today: string): CommandResult {
  const match = snapshot.matches.find((m) => m.game === input.game);
  if (!match) return unknownGame(input.game);

  const { pdf, boxScore } = input;
  if (!PDF_MAGIC.every((byte, i) => pdf[i] === byte)) return rejected(422, `game ${match.game}: the file is not a PDF`);
  if (pdf.byteLength > MAX_STATS_PDF_BYTES) {
    return rejected(422, `game ${match.game}: the PDF is ${pdf.byteLength} bytes, more than the ${MAX_STATS_PDF_BYTES} allowed`);
  }
  if (boxScore && boxScore.game !== match.game) {
    return rejected(422, `game ${match.game}: the box score is for game ${boxScore.game}`);
  }

  const matches = withMatch(snapshot.matches, { ...match, stats: statsPath(match.game) });
  // A box score must always come from the published PDF, so one that stays behind an unreadable PDF goes.
  const changes: ChangeSet = { putStatsPdfs: [{ game: match.game, content: pdf }] };
  if (boxScore) changes.putBoxScores = [boxScore];
  else if (snapshot.boxScores[match.game]) changes.removeBoxScores = [match.game];
  return conclude(snapshot, today, matches, changes, `admin: ${match.game} statistics${boxScore ? ' and box score' : ''}`, input.comment);
}

export interface ReplaceStandingsInput extends Common {
  standings: Standings;
}

/** Replaces the league table with a newer one. */
export function replaceStandings(snapshot: Snapshot, input: ReplaceStandingsInput, today: string): CommandResult {
  const { standings } = input;
  if (serializeStandings(standings) === serializeStandings(snapshot.standings)) return unchanged;

  const violations = validateStandings(standings, snapshot.matches, TEAMS);
  if (standings.date < snapshot.standings.date) {
    violations.unshift(`table: dated ${standings.date}, older than the current table (${snapshot.standings.date})`);
  }
  // A bulletin is published on its date, so a later date is a typing mistake that would block every newer table.
  if (standings.date > today) violations.unshift(`table: dated ${standings.date}, after today (${today})`);
  if (violations.length > 0) return rejected(422, ...violations);
  return { kind: 'changed', changes: { standings }, message: withComment(`admin: standings ${standings.source}`, input.comment) };
}

export interface PostponeInput extends Common {
  game: number;
}

/** Calls off a game that has not been played yet; its date stays until a new one is fixed. */
export function postpone(snapshot: Snapshot, input: PostponeInput, today: string): CommandResult {
  const match = snapshot.matches.find((m) => m.game === input.game);
  if (!match) return unknownGame(input.game);
  if (match.result) return rejected(422, `game ${match.game}: has been played, it cannot be postponed`);
  if (match.postponed) return unchanged;
  if (match.date < today) return rejected(422, `game ${match.game}: is dated ${match.date}, before today (${today}), it has no result and cannot be postponed`);

  const matches = withMatch(snapshot.matches, { ...match, postponed: true });
  return conclude(snapshot, today, matches, {}, `admin: ${match.game} postponed`, input.comment);
}

/** Takes the postponed mark off a game that will be played as scheduled after all. */
export function unpostpone(snapshot: Snapshot, input: PostponeInput, today: string): CommandResult {
  const match = snapshot.matches.find((m) => m.game === input.game);
  if (!match) return unknownGame(input.game);
  if (!match.postponed) return unchanged;

  const restored = { ...match };
  delete restored.postponed;
  const matches = withMatch(snapshot.matches, restored);
  return conclude(snapshot, today, matches, {}, `admin: ${match.game} no longer postponed`, input.comment);
}

export interface RescheduleInput extends Common {
  game: number;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM */
  time: string;
  /** Keeps the current venue when absent. */
  venue?: VenueId;
}

/** Gives a postponed game its new date, time and, if it moves, venue. */
export function reschedule(snapshot: Snapshot, input: RescheduleInput, today: string): CommandResult {
  const match = snapshot.matches.find((m) => m.game === input.game);
  if (!match) return unknownGame(input.game);
  if (!match.postponed) return rejected(422, `game ${match.game}: is not postponed, only a postponed game can be rescheduled`);

  const violations: string[] = [];
  if (!isCalendarDate(input.date)) violations.push(`game ${match.game}: "${input.date}" is not a date in the form YYYY-MM-DD`);
  else if (input.date < today) violations.push(`game ${match.game}: new date ${input.date} is before today (${today})`);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) violations.push(`game ${match.game}: "${input.time}" is not a time in the form HH:MM`);
  const venue = input.venue ?? match.venue;
  if (!Object.hasOwn(VENUES, venue)) violations.push(`game ${match.game}: unknown venue "${venue}"`);
  if (violations.length > 0) return rejected(422, ...violations);

  const moved: Match = { ...match, date: input.date, time: input.time, venue, revision: (match.revision ?? 0) + 1 };
  delete moved.postponed;
  // Array.sort is stable, so games starting together keep their order.
  const matches = withMatch(snapshot.matches, moved).sort((a, b) => {
    const x = a.date + a.time;
    const y = b.date + b.time;
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return conclude(snapshot, today, matches, {}, `admin: ${match.game} rescheduled to ${input.date} ${input.time}`, input.comment);
}

/** Largest number of photos added in one change. */
export const MAX_PHOTOS_PER_ADD = 100;

/** A photo whose two files were stored beforehand: the ids putBlob returned and the size of the display file. */
export interface UploadedPhoto {
  display: string;
  thumb: string;
  w: number;
  h: number;
}

export interface NewAlbumInput {
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** A played game the photos are of. */
  game?: number;
}

export interface AddPhotosInput extends Common {
  /** An existing album; exactly one of `album` and `newAlbum`. */
  album?: string;
  newAlbum?: NewAlbumInput;
  photos: UploadedPhoto[];
}

/** What the album looked like when the edit was made, to refuse an edit of an album changed since. */
export interface AlbumWas {
  title: string;
  date: string;
  /** The game linked to the album, or null for none. */
  game: number | null;
}

export interface EditAlbumInput extends Common {
  album: string;
  was: AlbumWas;
  title: string;
  date: string;
  /** The game the album belongs to, or null for none; an album left without photos loses its game. */
  game: number | null;
  /** The photos that stay, in their new order: every photo of the album except those in `remove`. */
  order: string[];
  /** Absent: the first photo of `order`. */
  cover?: string;
  remove: string[];
}

export interface DeleteAlbumInput extends Common {
  album: string;
}

const unknownAlbum = (album: string) => rejected(404, `album ${album.slice(0, 60)}: no such album`);

/** Words of the title in lowercase ASCII letters and digits joined by hyphens, at most 40 characters; "album" if none. */
export function albumSlug(title: string): string {
  const words = title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let slug = '';
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > 40) {
      if (!slug) slug = word.slice(0, 40);
      break;
    }
    slug = next;
  }
  return slug || 'album';
}

/** "<date>-<slug>", with -2, -3… when an album already has that id; the suffix may shorten the slug. */
function newAlbumId(date: string, title: string, gallery: Gallery): string {
  const taken = new Set(gallery.albums.map((a) => a.id));
  const slug = albumSlug(title);
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const id = `${date}-${slug.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

const photoFiles = (album: string, photo: string) => [photoUrl(album, photo, 'display'), photoUrl(album, photo, 'thumb')];

/** The matches with the album linked to `game` and to no other game; `game` undefined unlinks it everywhere. */
function linkAlbum(matches: readonly Match[], album: string, game: number | undefined): Match[] {
  return matches.map((m) => {
    if (m.game === game) return m.album === album ? m : { ...m, album };
    if (m.album !== album) return m;
    const unlinked = { ...m };
    delete unlinked.album;
    return unlinked;
  });
}

/** Why the album cannot be linked to that game; undefined when it can. */
function linkProblem(snapshot: Snapshot, album: string, game: number | undefined): CommandResult | undefined {
  if (game === undefined) return undefined;
  const match = snapshot.matches.find((m) => m.game === game);
  if (!match) return unknownGame(game);
  if (match.album !== undefined && match.album !== album) {
    return rejected(422, `game ${game}: already has the album ${match.album}; unlink it there first`);
  }
  return undefined;
}

/** Checks the whole resulting gallery and schedule against the files the change leaves, and describes the change. */
function concludeGallery(
  snapshot: Snapshot,
  today: string,
  gallery: Gallery,
  matches: Match[],
  changes: Omit<ChangeSet, 'gallery' | 'matches'>,
  message: string,
  comment?: string,
): CommandResult {
  const removed = new Set(changes.removePhotos ?? []);
  const files = [...snapshot.photoFiles.map((f) => f.path).filter((p) => !removed.has(p)), ...(changes.putPhotos ?? []).map((p) => p.path)];
  const violations = [...validateGallery(gallery, { matches, files }), ...validateMatches(matches, context(snapshot, today))];
  for (const album of gallery.albums) {
    if (album.date > today) violations.push(`album ${album.id}: dated ${album.date}, after today (${today})`);
  }
  if (violations.length > 0) return rejected(422, ...violations);
  const out: ChangeSet = { gallery, ...changes };
  if (!sameMatches(matches, snapshot.matches)) out.matches = matches;
  return { kind: 'changed', changes: out, message: withComment(message, comment) };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Adds photos stored beforehand to an album, or to a new album created with them. */
export function addPhotos(snapshot: Snapshot, input: AddPhotosInput, today: string): CommandResult {
  if ((input.album === undefined) === (input.newAlbum === undefined)) return rejected(422, 'name either an existing album or a new one');
  if (input.photos.length === 0) return rejected(422, 'no photos to add');
  if (input.photos.length > MAX_PHOTOS_PER_ADD) return rejected(422, `at most ${MAX_PHOTOS_PER_ADD} photos can be added at once`);

  const gallery = structuredClone(snapshot.gallery);
  let album: Album;
  let matches = snapshot.matches as Match[];
  if (input.newAlbum) {
    const { title, date, game } = input.newAlbum;
    if (!isCalendarDate(date)) return rejected(422, `album: "${date.slice(0, 20)}" is not a date in the form YYYY-MM-DD`);
    // The same request sent again after its answer was lost finds the album it created, with all its photos.
    const wanted = input.photos.map((p) => photoIdOf(p.display));
    const created = gallery.albums.some((a) => {
      if (a.title !== title.trim() || a.date !== date) return false;
      const ids = new Set(a.photos.map((p) => p.id));
      return wanted.every((id) => ids.has(id));
    });
    if (created) return unchanged;
    album = { id: newAlbumId(date, title.trim(), gallery), title: title.trim(), date, photos: [] };
    const problem = linkProblem(snapshot, album.id, game);
    if (problem) return problem;
    gallery.albums.push(album);
    if (game !== undefined) matches = linkAlbum(matches, album.id, game);
  } else {
    const found = gallery.albums.find((a) => a.id === input.album);
    if (!found) return unknownAlbum(input.album!);
    album = found;
  }

  const existing = new Set(album.photos.map((p) => p.id));
  const putPhotos: { path: string; blob: string }[] = [];
  const duplicates: string[] = [];
  for (const photo of input.photos) {
    const id = photoIdOf(photo.display);
    if (existing.has(id)) {
      duplicates.push(`photo ${id}: is already in the album ${album.id}`);
      continue;
    }
    existing.add(id);
    album.photos.push({ id, w: photo.w, h: photo.h } satisfies GalleryPhoto);
    const [display, thumb] = photoFiles(album.id, id);
    putPhotos.push({ path: display, blob: photo.display }, { path: thumb, blob: photo.thumb });
  }
  if (duplicates.length > 0) return rejected(422, ...duplicates);
  album.cover ??= album.photos[0].id;

  const added = plural(input.photos.length, 'photo');
  const message = input.newAlbum ? `admin: gallery ${album.id} created with ${added}` : `admin: gallery ${album.id} +${added}`;
  return concludeGallery(snapshot, today, gallery, matches, { putPhotos }, message, input.comment);
}

/** Renames, re-dates, relinks and reorders an album, chooses its cover and removes photos from it. */
export function editAlbum(snapshot: Snapshot, input: EditAlbumInput, today: string): CommandResult {
  const index = snapshot.gallery.albums.findIndex((a) => a.id === input.album);
  if (index < 0) return unknownAlbum(input.album);
  const current = snapshot.gallery.albums[index];

  const linkedGame = snapshot.matches.find((m) => m.album === current.id)?.game ?? null;
  if (current.title !== input.was.title || current.date !== input.was.date || linkedGame !== input.was.game) {
    return rejected(422, `album ${current.id}: it was changed meanwhile; reload and try again`);
  }
  const ids = new Set(current.photos.map((p) => p.id));
  const remove = new Set(input.remove);
  const stays = new Set([...ids].filter((id) => !remove.has(id)));
  const order = new Set(input.order);
  const sameSet = input.order.length === stays.size && order.size === stays.size && input.order.every((id) => stays.has(id));
  if (remove.size !== input.remove.length || input.remove.some((id) => !ids.has(id)) || !sameSet) {
    return rejected(422, `album ${current.id}: its photos changed meanwhile; reload and try again`);
  }
  if (!isCalendarDate(input.date)) return rejected(422, `album ${current.id}: "${input.date.slice(0, 20)}" is not a date in the form YYYY-MM-DD`);
  // An album without photos is not shown on the site, so a game card must not lead to it.
  const game = input.order.length === 0 ? undefined : (input.game ?? undefined);
  const problem = linkProblem(snapshot, current.id, game);
  if (problem) return problem;

  const byId = new Map(current.photos.map((p) => [p.id, p]));
  const photos = input.order.map((id) => byId.get(id)!);
  const cover = input.cover ?? photos[0]?.id;
  if (cover !== undefined && !order.has(cover)) return rejected(422, `album ${current.id}: the cover must be one of the photos that stay`);

  const album: Album = { id: current.id, title: input.title.trim(), date: input.date, photos };
  if (cover !== undefined) album.cover = cover;
  const gallery: Gallery = { albums: snapshot.gallery.albums.map((a, i) => (i === index ? album : a)) };
  const matches = linkAlbum(snapshot.matches, current.id, game);
  if (serializeGallery(gallery) === serializeGallery(snapshot.gallery) && sameMatches(matches, snapshot.matches)) return unchanged;

  const removePhotos = input.remove.flatMap((id) => photoFiles(current.id, id));
  const message = `admin: gallery ${current.id} edited${input.remove.length ? `, ${plural(input.remove.length, 'photo')} removed` : ''}`;
  return concludeGallery(snapshot, today, gallery, matches, removePhotos.length ? { removePhotos } : {}, message, input.comment);
}

/** Removes an album with all its files and its link to a game. */
export function deleteAlbum(snapshot: Snapshot, input: DeleteAlbumInput, today: string): CommandResult {
  const album = snapshot.gallery.albums.find((a) => a.id === input.album);
  if (!album) return unknownAlbum(input.album);

  const gallery: Gallery = { albums: snapshot.gallery.albums.filter((a) => a !== album) };
  const matches = linkAlbum(snapshot.matches, album.id, undefined);
  // Every gallery file of the album folder, also one no photo refers to; anything else there makes the rules refuse the change.
  const removePhotos = snapshot.photoFiles.map((f) => f.path).filter((p) => p.startsWith(`/photos/${album.id}/`) && isPhotoUrl(p));
  return concludeGallery(snapshot, today, gallery, matches, removePhotos.length ? { removePhotos } : {}, `admin: gallery ${album.id} deleted`, input.comment);
}
