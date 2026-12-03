import { describe, expect, it } from 'vitest';
import { MONTH_THEMES, TEAMS, VENUES } from '../src/data/fixtures.ts';
import { BOX_SCORES, MATCHES, STANDINGS, STATS_PATHS } from './fixtures/data.ts';
import type { Gallery, Match, Standings, TeamId, VenueId } from '../src/data/types.ts';
import { validateBoxScore, validateGallery, validateMatches, validatePhotoFiles, validateStandings, type DataContext } from '../src/data/validate.ts';

const ctx: DataContext = {
  today: '2026-11-12',
  teams: TEAMS,
  venues: VENUES,
  monthThemes: MONTH_THEMES,
  statsExists: (path) => STATS_PATHS.includes(path),
};

/** A copy of the schedule snapshot to break one rule in; `change` gets the copy and the match of a game. */
function matchesWith(game: number, change: (m: Match, all: Match[]) => void): Match[] {
  const all = structuredClone(MATCHES) as Match[];
  change(all.find((m) => m.game === game)!, all);
  return all;
}

describe('validateMatches', () => {
  it('accepts the schedule snapshot', () => {
    expect(validateMatches(structuredClone(MATCHES), ctx)).toEqual([]);
  });

  it('rejects a game number used twice', () => {
    expect(validateMatches(matchesWith(304, (m) => { m.game = 306; }), ctx)).toContainEqual(expect.stringContaining('game 306: game number is used more than once'));
  });

  it('rejects a schedule that is not sorted by date and time', () => {
    const all = structuredClone(MATCHES) as Match[];
    [all[0], all[1]] = [all[1], all[0]];
    expect(validateMatches(all, ctx)).toContainEqual(expect.stringContaining('starts earlier'));
  });

  it('rejects an unknown team and an unknown venue', () => {
    expect(validateMatches(matchesWith(310, (m) => { m.away = 'Nowhere' as TeamId; }), ctx)).toContainEqual(expect.stringContaining('game 310: unknown away team'));
    expect(validateMatches(matchesWith(310, (m) => { m.venue = 'moon' as VenueId; }), ctx)).toContainEqual(expect.stringContaining('game 310: unknown venue'));
  });

  it('rejects a date without a month theme', () => {
    expect(validateMatches(matchesWith(425, (m) => { m.date = '2027-03-03'; }), ctx)).toContainEqual(expect.stringContaining('game 425: no month theme'));
  });

  it('rejects a wrong venue unless the game was rescheduled', () => {
    expect(validateMatches(matchesWith(310, (m) => { m.venue = 'cefa'; }), ctx)).toContainEqual(expect.stringContaining('game 310: FDM A plays at "fdm"'));
    expect(validateMatches(matchesWith(310, (m) => { m.venue = 'cefa'; m.revision = 1; }), ctx)).toEqual([]);
  });

  it('rejects one FDM side playing twice on the same day', () => {
    // The derby of game 300 belongs to both sides, so a second B game on its day collides.
    expect(validateMatches(matchesWith(306, (m) => { m.date = '2026-10-14'; }), ctx)).toContainEqual(expect.stringContaining('FDM B: plays twice on 2026-10-14'));
  });

  it('rejects a score that is negative or not whole', () => {
    expect(validateMatches(matchesWith(310, (m) => { m.result!.home = -1; }), ctx)).toContainEqual(expect.stringContaining('game 310: final score'));
    expect(validateMatches(matchesWith(310, (m) => { m.result!.home = 72.5; }), ctx)).toContainEqual(expect.stringContaining('game 310: final score'));
  });

  it('rejects fewer than four periods and periods that do not add up', () => {
    expect(validateMatches(matchesWith(310, (m) => { m.result!.periods = m.result!.periods!.slice(0, 3); }), ctx)).toContainEqual(expect.stringContaining('game 310: has 3 periods'));
    expect(validateMatches(matchesWith(310, (m) => { m.result!.periods![0][0] += 1; }), ctx)).toContainEqual(expect.stringContaining('game 310: quarters add up to 73–57, final score is 72–57'));
  });

  it('rejects a result dated after today', () => {
    expect(validateMatches(structuredClone(MATCHES), { ...ctx, today: '2026-10-27' })).toContainEqual(expect.stringContaining('game 310: has a result but is dated 2026-10-28'));
  });

  it('rejects a postponed game with a result', () => {
    expect(validateMatches(matchesWith(317, (m) => { m.result = { home: 1, away: 0 }; }), ctx)).toContainEqual(expect.stringContaining('game 317: a postponed game'));
  });

  it('rejects a video or statistics without a result', () => {
    expect(validateMatches(matchesWith(317, (m) => { m.video = 'https://youtu.be/abc'; }), ctx)).toContainEqual(expect.stringContaining('game 317: has a video but no result'));
    expect(validateMatches(matchesWith(317, (m) => { m.stats = '/stats/317.pdf'; }), ctx)).toContainEqual(expect.stringContaining('game 317: has statistics but no result'));
  });

  it('rejects an album without a result, also on a postponed game', () => {
    expect(validateMatches(matchesWith(321, (m) => { m.album = '2026-11-16-la-perla'; }), ctx)).toContainEqual(expect.stringContaining('game 321: has an album but no result'));
    expect(validateMatches(matchesWith(317, (m) => { m.album = '2026-11-11-cefa'; }), ctx)).toContainEqual(expect.stringContaining('game 317: a postponed game has no result, video, statistics or album'));
  });

  it('accepts only https YouTube video links', () => {
    expect(validateMatches(matchesWith(306, (m) => { m.video = 'http://youtu.be/abc'; }), ctx)).toContainEqual(expect.stringContaining('game 306: video must use https'));
    expect(validateMatches(matchesWith(306, (m) => { m.video = 'https://vimeo.com/1'; }), ctx)).toContainEqual(expect.stringContaining('game 306: video host "vimeo.com" is not YouTube'));
    expect(validateMatches(matchesWith(306, (m) => { m.video = 'not a url'; }), ctx)).toContainEqual(expect.stringContaining('game 306: video "not a url" is not a valid URL'));
    expect(validateMatches(matchesWith(306, (m) => { m.video = ''; }), ctx)).toContainEqual(expect.stringContaining('game 306: video "" is not a valid URL'));
    expect(validateMatches(matchesWith(321, (m) => { m.video = ''; }), ctx)).toContainEqual(expect.stringContaining('game 321: has a video but no result'));
  });

  it('requires the statistics file at the game path', () => {
    expect(validateMatches(matchesWith(306, (m) => { m.stats = '/stats/999.pdf'; }), ctx)).toContainEqual(expect.stringContaining('game 306: statistics path must be /stats/306.pdf'));
    expect(validateMatches(structuredClone(MATCHES), { ...ctx, statsExists: () => false })).toContainEqual(expect.stringContaining('game 306: statistics file /stats/306.pdf does not exist'));
  });
});

describe('validateStandings', () => {
  const standingsWith = (change: (s: Standings) => void): Standings => {
    const s = structuredClone(STANDINGS);
    change(s);
    return s;
  };
  const check = (s: Standings) => validateStandings(s, MATCHES, TEAMS);

  it('accepts the table snapshot', () => {
    expect(check(structuredClone(STANDINGS))).toEqual([]);
  });

  it('rejects a missing team', () => {
    expect(check(standingsWith((s) => { s.rows = s.rows.filter((r) => r.team !== 'FDM B'); }))).toContainEqual(expect.stringContaining('FDM B: missing from the table'));
  });

  it('rejects wins plus losses that differ from the games played', () => {
    expect(check(standingsWith((s) => { s.rows[0].played += 1; }))).toContainEqual(expect.stringContaining('Pisces Lucca: won 4 plus lost 0 is not played 5'));
  });

  it('rejects points that are not two per win', () => {
    expect(check(standingsWith((s) => { s.rows[0].points = 7; }))).toContainEqual(expect.stringContaining('Pisces Lucca: 7 points for 4 wins'));
  });

  it('rejects a table that does not balance across the group', () => {
    expect(check(standingsWith((s) => { s.rows[6].pointsFor += 1; }))).toContainEqual(expect.stringContaining('table: points scored'));
  });

  it('rejects rows not ordered by points', () => {
    expect(check(standingsWith((s) => { [s.rows[0], s.rows[7]] = [s.rows[7], s.rows[0]]; }))).toContainEqual(expect.stringContaining('has more points than'));
  });

  it('rejects an FDM row that disagrees with the results', () => {
    expect(check(standingsWith((s) => { s.rows.find((r) => r.team === 'FDM A')!.pointsFor += 1; }))).toContainEqual(expect.stringContaining('FDM A: table has 247 points scored, its first 4 games (300, 304, 310, 314) have 246'));
  });

  it('rejects an FDM row with more games than results', () => {
    expect(check(standingsWith((s) => { s.rows.find((r) => r.team === 'FDM A')!.played += 1; }))).toContainEqual(expect.stringContaining('FDM A: table has 5 games, results have 4'));
  });

  it('names the game whose score is missing and the postponed games it does not count', () => {
    // A bulletin of 16 Nov counting game 321 (La Perla–FDM A) of that day; game 317 of 11 Nov is postponed.
    const s = standingsWith((t) => { t.date = '2026-11-16'; t.rows.find((r) => r.team === 'FDM A')!.played += 1; });
    expect(check(s)).toContainEqual(
      'FDM A: table has 5 games, results have 4 (300, 304, 310, 314); no score yet for game 321; postponed game 317 is not counted');
  });

  describe('a table that does not count the latest FDM result yet', () => {
    // A bulletin of 16 Nov published before game 321 (La Perla–FDM A) of that evening was played.
    const later = (change?: (s: Standings) => void) => standingsWith((s) => { s.date = '2026-11-16'; change?.(s); });
    const with321 = matchesWith(321, (m) => { m.result = { home: 50, away: 60 }; });

    it('is accepted', () => {
      expect(validateStandings(later(), with321, TEAMS)).toEqual([]);
    });

    it('is compared with the games it counts', () => {
      const s = later((t) => { t.rows.find((r) => r.team === 'FDM A')!.pointsAgainst -= 1; t.rows[0].pointsFor -= 1; });
      expect(validateStandings(s, with321, TEAMS)).toEqual(['FDM A: table has 191 points conceded, its first 4 games (300, 304, 310, 314) have 192']);
    });
  });
});

describe('validateBoxScore', () => {
  const box = () => structuredClone(BOX_SCORES[310]);
  const match = () => structuredClone(MATCHES.find((m) => m.game === 310)!) as Match;

  it('accepts a box score snapshot', () => {
    expect(validateBoxScore(box(), match())).toEqual([]);
  });

  it('rejects totals that differ from the result', () => {
    const m = match();
    m.result!.home = 73;
    expect(validateBoxScore(box(), m)).toContainEqual(expect.stringContaining('box score 310: totals 72–57, result is 73–57'));
  });

  it('rejects a player line that does not add up', () => {
    const b = box();
    b.home.players.find((p) => p.stats)!.stats!.pts += 1;
    expect(validateBoxScore(b, match())).toContainEqual(expect.stringContaining('box score 310 home'));
  });

  it('reports malformed minutes instead of throwing', () => {
    const b = box();
    b.home.players.find((p) => p.stats)!.stats!.min = 'abc';
    expect(validateBoxScore(b, match())).toContainEqual(expect.stringContaining('minutes "abc" are not mm:ss'));
  });

  it('rejects a box score without a match', () => {
    expect(validateBoxScore(box(), undefined)).toContainEqual(expect.stringContaining('box score 310: no match with game number 310'));
  });
});

describe('validateGallery', () => {
  const DERBY = '2026-10-21-perignano';
  const files = (album: string, ...photos: string[]) => photos.flatMap((p) => [`/photos/${album}/${p}.jpg`, `/photos/${album}/${p}.thumb.jpg`]);
  const gallery = (): Gallery => ({
    albums: [
      { id: DERBY, title: 'FDM B – Perignano', date: '2026-10-21', cover: 'bbbbbbbbbb', photos: [{ id: 'aaaaaaaaaa', w: 1600, h: 1067 }, { id: 'bbbbbbbbbb', w: 1067, h: 1600 }] },
      { id: '2026-11-01-training', title: 'Training', date: '2026-11-01', photos: [] },
    ],
  });
  const linked = matchesWith(306, (m) => { m.album = DERBY; });
  const valid = { matches: linked, files: files(DERBY, 'aaaaaaaaaa', 'bbbbbbbbbb') };
  const check = (change: (g: Gallery) => void, context = valid) => {
    const g = gallery();
    change(g);
    return validateGallery(g, context);
  };

  it('accepts albums with their files and a linked game, and an empty gallery', () => {
    expect(validateGallery(gallery(), valid)).toEqual([]);
    expect(validateGallery({ albums: [] }, { matches: MATCHES, files: [] })).toEqual([]);
  });

  it('rejects ids that are not YYYY-MM-DD-slug and ten hex digits, and ids used twice', () => {
    expect(check((g) => { g.albums[1].id = '../etc'; })).toContainEqual(expect.stringContaining('album ../etc: id must be YYYY-MM-DD-slug'));
    expect(check((g) => { g.albums[1].id = '2026-11-01-Training'; })).toContainEqual(expect.stringContaining('id must be YYYY-MM-DD-slug'));
    expect(check((g) => { g.albums[1].id = '2026-11-01-a--b'; })).toContainEqual(expect.stringContaining('id must be YYYY-MM-DD-slug'));
    expect(check((g) => { g.albums[1].id = `2026-11-01-${'a'.repeat(41)}`; })).toContainEqual(expect.stringContaining('id must be YYYY-MM-DD-slug'));
    expect(check((g) => { g.albums[1].id = DERBY; })).toContainEqual(`album ${DERBY}: id is used more than once`);
    expect(check((g) => { g.albums[0].photos[1].id = 'aaaaaaaaaa'; g.albums[0].cover = 'aaaaaaaaaa'; }, { ...valid, files: files(DERBY, 'aaaaaaaaaa') }))
      .toEqual([`album ${DERBY}: photo aaaaaaaaaa: id is used more than once`]);
    expect(check((g) => { g.albums[0].photos[0].id = 'AAAAAAAAAA'; })).toContainEqual(expect.stringContaining('photo AAAAAAAAAA: id must be ten lowercase hex digits'));
  });

  it('rejects an empty, padded or overlong title, control characters and an impossible date', () => {
    expect(check((g) => { g.albums[1].title = '  '; })).toContainEqual(expect.stringContaining('title must be non-empty text'));
    expect(check((g) => { g.albums[1].title = ' Training'; })).toContainEqual(expect.stringContaining('title must be non-empty text'));
    expect(check((g) => { g.albums[1].title = 'x'.repeat(101); })).toContainEqual(expect.stringContaining('title is longer than 100 characters'));
    expect(check((g) => { g.albums[1].title = 'a\nb'; })).toContainEqual(expect.stringContaining('title contains control characters'));
    expect(check((g) => { g.albums[1].date = '2026-02-30'; })).toContainEqual(expect.stringContaining('date "2026-02-30" is not a date'));
  });

  it('rejects a photo size outside 1 to 1600 pixels', () => {
    expect(check((g) => { g.albums[0].photos[0].w = 1601; })).toContainEqual(expect.stringContaining('photo aaaaaaaaaa: size 1601×1067'));
    expect(check((g) => { g.albums[0].photos[0].h = 0; })).toContainEqual(expect.stringContaining('photo aaaaaaaaaa: size 1600×0'));
    expect(check((g) => { g.albums[0].photos[0].w = 10.5; })).toContainEqual(expect.stringContaining('must be whole pixels'));
  });

  it('requires a cover among the photos exactly when the album has photos', () => {
    expect(check((g) => { delete g.albums[0].cover; })).toContainEqual(`album ${DERBY}: cover must be one of its photos`);
    expect(check((g) => { g.albums[0].cover = 'cccccccccc'; })).toContainEqual(`album ${DERBY}: cover must be one of its photos`);
    expect(check((g) => { g.albums[1].cover = 'aaaaaaaaaa'; })).toContainEqual('album 2026-11-01-training: an album without photos has no cover');
  });

  it('requires both files of every photo and no other file under /photos', () => {
    const missing = { ...valid, files: valid.files.filter((f) => !f.endsWith('bbbbbbbbbb.thumb.jpg')) };
    expect(validateGallery(gallery(), missing)).toEqual([`/photos/${DERBY}/bbbbbbbbbb.thumb.jpg: file is missing`]);
    const orphans = { ...valid, files: [...valid.files, `/photos/${DERBY}/cccccccccc.jpg`, '/photos/2026-09-01-old/dddddddddd.jpg'] };
    expect(validateGallery(gallery(), orphans)).toEqual([
      `/photos/${DERBY}/cccccccccc.jpg: file belongs to no photo of the gallery`,
      '/photos/2026-09-01-old/dddddddddd.jpg: file belongs to no photo of the gallery',
    ]);
  });

  it('rejects a game linked to a missing album and an album linked to two games', () => {
    const unknown = { ...valid, matches: matchesWith(306, (m) => { m.album = '2026-10-21-nowhere'; }) };
    expect(validateGallery(gallery(), unknown)).toEqual(['game 306: album "2026-10-21-nowhere" does not exist']);
    const twice = { ...valid, matches: matchesWith(306, (m, all) => { m.album = DERBY; all.find((x) => x.game === 309)!.album = DERBY; }) };
    expect(validateGallery(gallery(), twice)).toEqual([`album ${DERBY}: linked to games 306 and 309, at most one is allowed`]);
  });
});

describe('validatePhotoFiles', () => {
  const ALBUM = '2026-10-21-perignano';
  const PHOTO = { id: 'aaaaaaaaaa', w: 1600, h: 1067 };
  const DISPLAY = `/photos/${ALBUM}/aaaaaaaaaa.jpg`;
  const THUMB = `/photos/${ALBUM}/aaaaaaaaaa.thumb.jpg`;

  /** The header of a JPEG of that size, optionally with an Exif segment, followed by a stub of image data. */
  function jpeg(width: number, height: number, { exif = false } = {}): Uint8Array {
    const app1 = exif ? [0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00] : [];
    const sof = [0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x01, 0x01, 0x11, 0x00];
    return new Uint8Array([0xff, 0xd8, ...app1, ...sof, 0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9]);
  }
  const NOT_JPEG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  it('accepts a display file of the recorded size and a thumbnail of at most 480 pixels, both without Exif', () => {
    expect(validatePhotoFiles(ALBUM, PHOTO, jpeg(1600, 1067), jpeg(480, 320))).toEqual([]);
    expect(validatePhotoFiles(ALBUM, { ...PHOTO, w: 1067, h: 1600 }, jpeg(1067, 1600), jpeg(320, 480))).toEqual([]);
  });

  it('rejects a file that is not a readable JPEG', () => {
    expect(validatePhotoFiles(ALBUM, PHOTO, NOT_JPEG, jpeg(480, 320))).toEqual([`${DISPLAY}: not a readable JPEG file`]);
    expect(validatePhotoFiles(ALBUM, PHOTO, jpeg(1600, 1067), NOT_JPEG)).toEqual([`${THUMB}: not a readable JPEG file`]);
  });

  it('rejects a display file whose size differs from the recorded one', () => {
    expect(validatePhotoFiles(ALBUM, PHOTO, jpeg(1600, 1066), jpeg(480, 320))).toEqual([`${DISPLAY}: size 1600×1066 differs from the recorded 1600×1067`]);
  });

  it('rejects Exif in either file', () => {
    expect(validatePhotoFiles(ALBUM, PHOTO, jpeg(1600, 1067, { exif: true }), jpeg(480, 320))).toEqual([`${DISPLAY}: carries Exif data`]);
    expect(validatePhotoFiles(ALBUM, PHOTO, jpeg(1600, 1067), jpeg(480, 320, { exif: true }))).toEqual([`${THUMB}: carries Exif data`]);
  });

  it('rejects a thumbnail larger than 480 pixels on its longer side', () => {
    expect(validatePhotoFiles(ALBUM, PHOTO, jpeg(1600, 1067), jpeg(481, 320))).toEqual([`${THUMB}: size 481×320 is larger than 480 pixels`]);
    expect(validatePhotoFiles(ALBUM, PHOTO, jpeg(1600, 1067), jpeg(320, 481))).toEqual([`${THUMB}: size 320×481 is larger than 480 pixels`]);
  });
});
