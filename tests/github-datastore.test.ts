import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RateLimitedError, VersionConflictError, type ChangeSet } from '../src/admin/datastore.ts';
import { GitHubDataStore, serializeBoxScore } from '../src/admin/github-datastore.ts';
import { serializeGallery, serializeMatches, serializeStandings } from '../src/data/serialize.ts';
import type { BoxScore, Gallery, Match, Standings } from '../src/data/types.ts';

const TOKEN = 'github_pat_SECRET123';
const OID = 'a'.repeat(40);
const NEW_OID = 'b'.repeat(40);
const TREE = 'c'.repeat(40);
const NEW_TREE = 'd'.repeat(40);
const BLOB = 'e'.repeat(40);
const ALBUM = '2026-10-21-perignano';
const GALLERY_TEXT = serializeGallery({
  albums: [{ id: ALBUM, title: 'FDM B – Perignano', date: '2026-10-21', cover: 'aaaaaaaaaa', photos: [{ id: 'aaaaaaaaaa', w: 1600, h: 1067 }] }],
});

const file = (path: string) => readFileSync(new URL(`./fixtures/data/${path}`, import.meta.url), 'utf8');
const MATCHES_TEXT = file('matches.json');
const STANDINGS_TEXT = file('standings.json');
const BOX_GAMES = [306, 309, 310, 314];
const BOX_TEXTS = Object.fromEntries(BOX_GAMES.map((game) => [game, file(`boxscores/${game}.json`)]));

interface Call {
  url: string;
  method: string;
  headers: Headers;
  query: string;
  variables: Record<string, unknown>;
  /** Body of a REST call. */
  body?: Record<string, unknown>;
}

type Answer = { status?: number; body: unknown; headers?: Record<string, string> } | Error;

/** Answers of the REST Git Data API by "METHOD path" after /repos/owner/fdm-basket/, e.g. "POST git/trees". */
const REST_ANSWERS: Record<string, Answer> = {
  'POST git/blobs': { status: 201, body: { sha: BLOB } },
  [`GET git/commits/${OID}`]: { body: { sha: OID, tree: { sha: TREE } } },
  'POST git/trees': { status: 201, body: { sha: NEW_TREE } },
  'POST git/commits': { status: 201, body: { sha: NEW_OID, html_url: `https://github.com/o/r/commit/${NEW_OID}` } },
  'PATCH git/refs/heads/main': { body: { ref: 'refs/heads/main', object: { sha: NEW_OID } } },
};

/**
 * A fake GitHub: the GraphQL endpoint answers the head query, the data query and the commit mutation;
 * the REST endpoints of the repository answer from REST_ANSWERS, with `rest` taking precedence.
 */
function fakeGitHub(
  commitAnswer: Answer = { body: { data: { createCommitOnBranch: { commit: { oid: NEW_OID, url: `https://github.com/o/r/commit/${NEW_OID}` } } } } },
  rest: Record<string, Answer> = {},
) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init!.headers);
    const reply = (answer: Answer) => {
      if (answer instanceof Error) throw answer;
      const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
      return new Response(text, { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json', ...answer.headers } });
    };
    const prefix = 'https://api.github.com/repos/owner/fdm-basket/';
    if (url.startsWith(prefix)) {
      const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>);
      calls.push({ url, method, headers, query: '', variables: {}, body });
      const key = `${method} ${url.slice(prefix.length)}`;
      const answer = rest[key] ?? REST_ANSWERS[key];
      return reply(answer ?? { status: 404, body: { message: 'Not Found' } });
    }
    const { query, variables } = JSON.parse(String(init!.body)) as { query: string; variables: Record<string, unknown> };
    calls.push({ url, method, headers, query, variables });
    let answer: Answer;
    if (query.includes('createCommitOnBranch')) answer = commitAnswer;
    else if (query.includes('qualifiedName')) answer = { body: { data: { repository: { ref: { target: { oid: OID } } } } } };
    else {
      const blob = (text: string) => ({ text, isTruncated: false });
      answer = {
        body: {
          data: {
            repository: {
              matches: blob(MATCHES_TEXT),
              standings: blob(STANDINGS_TEXT),
              boxScores: {
                entries: [
                  ...BOX_GAMES.map((game) => ({ name: `${game}.json`, type: 'blob', object: blob(BOX_TEXTS[game]) })),
                  { name: 'README.md', type: 'blob', object: blob('notes') },
                ],
              },
              stats: { entries: [{ name: '306.pdf', type: 'blob' }, { name: '310.pdf', type: 'blob' }, { name: '.gitkeep', type: 'blob' }] },
              gallery: blob(GALLERY_TEXT),
              photos: {
                entries: [
                  {
                    name: ALBUM,
                    type: 'tree',
                    oid: '1'.repeat(40),
                    object: {
                      entries: [
                        { name: 'aaaaaaaaaa.jpg', type: 'blob', oid: '2'.repeat(40) },
                        { name: 'aaaaaaaaaa.thumb.jpg', type: 'blob', oid: '3'.repeat(40) },
                        { name: 'nested', type: 'tree', oid: '4'.repeat(40) },
                      ],
                    },
                  },
                  { name: 'stray.jpg', type: 'blob', oid: '5'.repeat(40), object: {} },
                ],
              },
            },
          },
        },
      };
    }
    return reply(answer);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const storeWith = (fetch: typeof globalThis.fetch) => new GitHubDataStore({ token: TOKEN, repo: 'owner/fdm-basket', branch: 'main', fetch });

const decode = (base64: string) => Buffer.from(base64, 'base64').toString('utf8');

async function failureOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('did not fail');
}

describe('GitHubDataStore.load', () => {
  it('reads every file at the head commit of the branch', async () => {
    const github = fakeGitHub();
    const snapshot = await storeWith(github.fetch).load();

    expect(github.calls).toHaveLength(2);
    expect(github.calls[0].variables).toEqual({ owner: 'owner', name: 'fdm-basket', ref: 'refs/heads/main' });
    const { owner, name, ...expressions } = github.calls[1].variables;
    expect({ owner, name }).toEqual({ owner: 'owner', name: 'fdm-basket' });
    expect(expressions).toEqual({
      matches: `${OID}:src/data/matches.json`,
      standings: `${OID}:src/data/standings.json`,
      boxScores: `${OID}:src/data/boxscores`,
      stats: `${OID}:public/stats`,
      gallery: `${OID}:src/data/gallery.json`,
      photos: `${OID}:public/photos`,
    });

    expect(snapshot.version).toBe(OID);
    expect(snapshot.matches).toEqual(JSON.parse(MATCHES_TEXT));
    expect(snapshot.standings).toEqual(JSON.parse(STANDINGS_TEXT));
    expect(Object.keys(snapshot.boxScores).map(Number)).toEqual(BOX_GAMES);
    expect(snapshot.boxScores[310]).toEqual(JSON.parse(BOX_TEXTS[310]));
    expect(snapshot.statsPaths).toEqual(['/stats/306.pdf', '/stats/310.pdf']);
    expect(snapshot.gallery).toEqual(JSON.parse(GALLERY_TEXT));
    // Anything but the files of an album folder is listed too, so that the gallery rules report it.
    expect(snapshot.photoFiles).toEqual([
      { path: `/photos/${ALBUM}/aaaaaaaaaa.jpg`, oid: '2'.repeat(40) },
      { path: `/photos/${ALBUM}/aaaaaaaaaa.thumb.jpg`, oid: '3'.repeat(40) },
      { path: `/photos/${ALBUM}/nested/`, oid: '4'.repeat(40) },
      { path: '/photos/stray.jpg', oid: '5'.repeat(40) },
    ]);
  });

  it('sends the token and a User-Agent to the GraphQL endpoint', async () => {
    const github = fakeGitHub();
    await storeWith(github.fetch).load();
    for (const call of github.calls) {
      expect(call.url).toBe('https://api.github.com/graphql');
      expect(call.headers.get('Authorization')).toBe(`bearer ${TOKEN}`);
      expect(call.headers.get('User-Agent')).toBeTruthy();
    }
  });
});

describe('GitHubDataStore.save', () => {
  const matches = JSON.parse(MATCHES_TEXT) as Match[];
  const standings = JSON.parse(STANDINGS_TEXT) as Standings;
  const box = JSON.parse(BOX_TEXTS[310]) as BoxScore;
  box.home.players[0].name = 'À NICCOLÒ';
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0x80, 0xe2]);

  it('commits the changed files on the loaded version in one call', async () => {
    const github = fakeGitHub();
    const changes: ChangeSet = { matches, standings, putBoxScores: [box], removeBoxScores: [306], putStatsPdfs: [{ game: 310, content: pdf }] };
    const saved = await storeWith(github.fetch).save(changes, OID, 'admin: 310 statistics and box score\n\nfixed · typo\nsecond line');

    expect(saved).toEqual({ version: NEW_OID, url: `https://github.com/o/r/commit/${NEW_OID}` });
    expect(github.calls).toHaveLength(1);
    const { input } = github.calls[0].variables as {
      input: {
        branch: unknown;
        expectedHeadOid: string;
        message: unknown;
        fileChanges: { additions: { path: string; contents: string }[]; deletions: { path: string }[] };
      };
    };
    expect(input.branch).toEqual({ repositoryNameWithOwner: 'owner/fdm-basket', branchName: 'main' });
    expect(input.expectedHeadOid).toBe(OID);
    expect(input.message).toEqual({ headline: 'admin: 310 statistics and box score', body: 'fixed · typo\nsecond line' });

    const added = Object.fromEntries(input.fileChanges.additions.map((a) => [a.path, a.contents]));
    expect(Object.keys(added)).toEqual(['src/data/matches.json', 'src/data/standings.json', 'src/data/boxscores/310.json', 'public/stats/310.pdf']);
    expect(decode(added['src/data/matches.json'])).toBe(serializeMatches(matches));
    expect(decode(added['src/data/standings.json'])).toBe(serializeStandings(standings));
    expect(decode(added['src/data/standings.json'])).toContain('CU 05 · 06/11/2026');
    expect(decode(added['src/data/boxscores/310.json'])).toBe(serializeBoxScore(box));
    expect(decode(added['src/data/boxscores/310.json'])).toContain('À NICCOLÒ');
    expect([...Buffer.from(added['public/stats/310.pdf'], 'base64')]).toEqual([...pdf]);
    expect(input.fileChanges.deletions).toEqual([{ path: 'src/data/boxscores/306.json' }]);
  });

  it('encodes a statistics file larger than one chunk', async () => {
    const github = fakeGitHub();
    const big = new Uint8Array(200_000).map((_, i) => (i * 7) % 256);
    await storeWith(github.fetch).save({ putStatsPdfs: [{ game: 310, content: big }] }, OID, 'admin: 310 statistics');
    const { input } = github.calls[0].variables as { input: { message: unknown; fileChanges: { additions: { contents: string }[] } } };
    expect(Buffer.from(input.fileChanges.additions[0].contents, 'base64').equals(Buffer.from(big))).toBe(true);
    expect(input.message).toEqual({ headline: 'admin: 310 statistics' });
  });

  it.each([
    ['a box score of a game that is not a whole number', { putBoxScores: [{ ...box, game: 1.5 }] }],
    ['a removal outside the box scores', { removeBoxScores: ['../../package' as unknown as number] }],
    ['a statistics file of game 0', { putStatsPdfs: [{ game: 0, content: pdf }] }],
    ['an unknown kind of change', { files: [{ path: '.github/workflows/x.yml' }] } as unknown as ChangeSet],
    ['the same file put and removed', { putBoxScores: [box], removeBoxScores: [310] }],
    ['no change at all', {}],
  ])('refuses %s without calling GitHub', async (_, changes) => {
    const github = fakeGitHub();
    await expect(storeWith(github.fetch).save(changes as ChangeSet, OID, 'admin: x')).rejects.toThrow();
    expect(github.calls).toHaveLength(0);
  });

  it('reports a moved branch as a version conflict', async () => {
    const stale = {
      body: {
        data: { createCommitOnBranch: null },
        errors: [{ type: 'STALE_DATA', path: ['createCommitOnBranch'], message: `Expected branch to point to "${OID}" but it did not. Pull and try again.` }],
      },
    };
    const github = fakeGitHub(stale);
    await expect(storeWith(github.fetch).save({ matches }, OID, 'admin: x')).rejects.toBeInstanceOf(VersionConflictError);

    const untyped = { body: { data: null, errors: [{ message: `Expected branch to point to "${OID}" but it did not. Pull and try again.` }] } };
    await expect(storeWith(fakeGitHub(untyped).fetch).save({ matches }, OID, 'admin: x')).rejects.toBeInstanceOf(VersionConflictError);
  });

  it.each<[string, Answer]>([
    ['bad credentials', { status: 401, body: { message: 'Bad credentials' } }],
    ['a GraphQL error echoing the token', { body: { data: null, errors: [{ type: 'FORBIDDEN', message: `token ${TOKEN} cannot push` }] } }],
    ['a network failure naming the token', new TypeError(`invalid header value bearer ${TOKEN}`)],
    ['an unreadable answer', { status: 502, body: 'not json' }],
  ])('fails on %s without revealing the token', async (_, answer) => {
    const error = await failureOf(storeWith(fakeGitHub(answer).fetch).save({ matches }, OID, 'admin: x'));
    expect(error).not.toBeInstanceOf(VersionConflictError);
    expect(error.message).toMatch(/^GitHub: /);
    expect(error.message).not.toContain(TOKEN);
    expect(error.stack ?? '').not.toContain(TOKEN);
  });
});

describe('GitHubDataStore.putBlob', () => {
  it('stores the base64 content as sent and returns its id', async () => {
    const github = fakeGitHub();
    const base64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');
    expect(await storeWith(github.fetch).putBlob(base64)).toBe(BLOB);
    expect(github.calls).toHaveLength(1);
    expect(github.calls[0]).toMatchObject({ method: 'POST', url: 'https://api.github.com/repos/owner/fdm-basket/git/blobs', body: { content: base64, encoding: 'base64' } });
    expect(github.calls[0].headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(github.calls[0].headers.get('User-Agent')).toBeTruthy();
  });

  it.each(['', 'abc', 'abcde'])('refuses %j, which cannot be base64, without calling GitHub', async (text) => {
    const github = fakeGitHub();
    await expect(storeWith(github.fetch).putBlob(text)).rejects.toThrow('not base64');
    expect(github.calls).toHaveLength(0);
  });

  it('fails on an answer without an id, and on a refusal without revealing the token', async () => {
    await expect(storeWith(fakeGitHub(undefined, { 'POST git/blobs': { status: 201, body: {} } }).fetch).putBlob('AAAA')).rejects.toThrow('has no id');
    const error = await failureOf(storeWith(fakeGitHub(undefined, { 'POST git/blobs': { status: 403, body: { message: `token ${TOKEN} denied` } } }).fetch).putBlob('AAAA'));
    expect(error.message).toMatch(/^GitHub: HTTP 403 on POST git\/blobs/);
    expect(error.message).not.toContain(TOKEN);
  });
});

describe('GitHubDataStore.save of a gallery change', () => {
  const matches = JSON.parse(MATCHES_TEXT) as Match[];
  const gallery = JSON.parse(GALLERY_TEXT) as Gallery;
  const display = `/photos/${ALBUM}/bbbbbbbbbb.jpg`;
  const thumb = `/photos/${ALBUM}/bbbbbbbbbb.thumb.jpg`;
  const changes: ChangeSet = {
    matches,
    gallery,
    putPhotos: [{ path: display, blob: BLOB }, { path: thumb, blob: 'f'.repeat(40) }],
    removePhotos: [`/photos/${ALBUM}/aaaaaaaaaa.jpg`],
  };

  it('builds a tree on the loaded commit, commits it on that commit and moves the branch without force', async () => {
    const github = fakeGitHub();
    const saved = await storeWith(github.fetch).save(changes, OID, 'admin: gallery 2 photos\n\nfrom the match');

    expect(saved).toEqual({ version: NEW_OID, url: `https://github.com/o/r/commit/${NEW_OID}` });
    expect(github.calls.map((c) => `${c.method} ${c.url.replace('https://api.github.com/repos/owner/fdm-basket/', '')}`)).toEqual([
      `GET git/commits/${OID}`,
      'POST git/trees',
      'POST git/commits',
      'PATCH git/refs/heads/main',
    ]);
    expect(github.calls[1].body).toEqual({
      base_tree: TREE,
      tree: [
        { path: 'src/data/matches.json', mode: '100644', type: 'blob', content: serializeMatches(matches) },
        { path: 'src/data/gallery.json', mode: '100644', type: 'blob', content: serializeGallery(gallery) },
        { path: `public${display}`, mode: '100644', type: 'blob', sha: BLOB },
        { path: `public${thumb}`, mode: '100644', type: 'blob', sha: 'f'.repeat(40) },
        { path: `public/photos/${ALBUM}/aaaaaaaaaa.jpg`, mode: '100644', type: 'blob', sha: null },
      ],
    });
    expect(github.calls[2].body).toEqual({ message: 'admin: gallery 2 photos\n\nfrom the match', tree: NEW_TREE, parents: [OID] });
    expect(github.calls[3].body).toEqual({ sha: NEW_OID, force: false });
  });

  it('commits a gallery change without files, e.g. a new order, the same way', async () => {
    const github = fakeGitHub();
    await storeWith(github.fetch).save({ gallery }, OID, 'admin: gallery order');
    expect(github.calls.map((c) => c.method)).toEqual(['GET', 'POST', 'POST', 'PATCH']);
    expect(github.calls.some((c) => c.url.endsWith('/graphql'))).toBe(false);
  });

  it('reports a branch that moved meanwhile as a version conflict', async () => {
    const notFastForward = { status: 422, body: { message: 'Update is not a fast forward', status: '422' } };
    const github = fakeGitHub(undefined, { 'PATCH git/refs/heads/main': notFastForward });
    await expect(storeWith(github.fetch).save(changes, OID, 'admin: x')).rejects.toBeInstanceOf(VersionConflictError);
  });

  it.each<[string, Record<string, Answer>]>([
    ['content GitHub does not have', { 'POST git/trees': { status: 422, body: { message: `tree.sha ${BLOB} is not a valid blob` } } }],
    ['another refusal to move the branch', { 'PATCH git/refs/heads/main': { status: 422, body: { message: 'Reference does not exist' } } }],
    ['a refusal echoing the token', { 'POST git/commits': { status: 403, body: { message: `token ${TOKEN} cannot push` } } }],
    ['a commit without an id', { 'POST git/commits': { status: 201, body: {} } }],
    ['an unreadable answer', { 'POST git/trees': { status: 201, body: 'not json' } }],
    ['a network failure naming the token', { [`GET git/commits/${OID}`]: new TypeError(`invalid header value Bearer ${TOKEN}`) }],
  ])('fails on %s, not as a conflict and without revealing the token', async (_, rest) => {
    const error = await failureOf(storeWith(fakeGitHub(undefined, rest).fetch).save(changes, OID, 'admin: x'));
    expect(error).not.toBeInstanceOf(VersionConflictError);
    expect(error.message).toMatch(/^GitHub: /);
    expect(error.message).not.toContain(TOKEN);
    expect(error.stack ?? '').not.toContain(TOKEN);
  });

  it.each([
    ['a gallery file outside /photos', { putPhotos: [{ path: '/stats/310.pdf', blob: BLOB }] }],
    ['a path that climbs out of the album', { putPhotos: [{ path: `/photos/${ALBUM}/../../src/x.jpg`, blob: BLOB }] }],
    ['a removal outside the gallery', { removePhotos: ['/index.html'] }],
    ['content that is not a git id', { putPhotos: [{ path: display, blob: 'HEAD' }] }],
    ['the same file put and removed', { putPhotos: [{ path: display, blob: BLOB }], removePhotos: [display] }],
    ['a statistics PDF in a gallery change', { gallery, putStatsPdfs: [{ game: 310, content: new Uint8Array([0x25]) }] }],
  ])('refuses %s without calling GitHub', async (_, bad) => {
    const github = fakeGitHub();
    await expect(storeWith(github.fetch).save(bad as ChangeSet, OID, 'admin: x')).rejects.toThrow();
    expect(github.calls).toHaveLength(0);
  });
});

describe('GitHubDataStore when GitHub asks to slow down', () => {
  const SECONDARY = 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.';
  const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);

  afterEach(() => {
    vi.useRealTimers();
  });

  const blobRefusal = async (answer: Answer) => failureOf(storeWith(fakeGitHub(undefined, { 'POST git/blobs': answer }).fetch).putBlob('AAAA'));

  it.each<[string, Answer, number]>([
    ['a 403 naming the secondary rate limit, with retry-after', { status: 403, body: { message: SECONDARY }, headers: { 'retry-after': '30' } }, 30],
    ['a 429 without any header', { status: 429, body: { message: 'Too many requests' } }, 60],
    ['a 403 naming the rate limit, without any header', { status: 403, body: { message: `API rate limit exceeded for ${TOKEN}` } }, 60],
    ['a 403 with nothing remaining until the reset', { status: 403, body: { message: 'Forbidden' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(NOW / 1000 + 125) } }, 125],
    ['a 403 with nothing remaining and a reset already past', { status: 403, body: {}, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(NOW / 1000 - 5) } }, 1],
    ['a 429 whose retry-after wins over the reset', { status: 429, body: {}, headers: { 'retry-after': '7', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(NOW / 1000 + 600) } }, 7],
  ])('recognises %s when storing a file', async (_, answer, seconds) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const error = await blobRefusal(answer);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).retryAfter).toBe(seconds);
    expect(error.message).toMatch(/^GitHub: HTTP 4\d\d on POST git\/blobs/);
    expect(error.message).not.toContain(TOKEN);
  });

  it('keeps another refusal an ordinary error', async () => {
    const forbidden = await blobRefusal({ status: 403, body: { message: 'Resource not accessible by personal access token' }, headers: { 'x-ratelimit-remaining': '4999' } });
    expect(forbidden).not.toBeInstanceOf(RateLimitedError);
    expect(forbidden.message).toMatch(/^GitHub: HTTP 403 on POST git\/blobs/);
  });

  it('recognises it on a step of a gallery commit, not as a conflict', async () => {
    const rest = { 'POST git/trees': { status: 403, body: { message: SECONDARY }, headers: { 'retry-after': '90' } } };
    const error = await failureOf(storeWith(fakeGitHub(undefined, rest).fetch).save({ gallery: JSON.parse(GALLERY_TEXT) as Gallery }, OID, 'admin: x'));
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).retryAfter).toBe(90);
  });

  it.each<[string, Answer, number]>([
    ['a 403 naming the secondary rate limit', { status: 403, body: { message: SECONDARY }, headers: { 'retry-after': '45' } }, 45],
    ['a RATE_LIMITED error', { body: { data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] } }, 60],
  ])('recognises %s of the GraphQL API', async (_, answer, seconds) => {
    const error = await failureOf(storeWith(fakeGitHub(answer).fetch).save({ matches: JSON.parse(MATCHES_TEXT) as Match[] }, OID, 'admin: x'));
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).retryAfter).toBe(seconds);
    expect(error.message).not.toContain(TOKEN);
  });
});
