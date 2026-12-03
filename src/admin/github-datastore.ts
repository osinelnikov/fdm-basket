import { serializeGallery, serializeMatches, serializeStandings } from '../data/serialize.ts';
import type { BoxScore, Gallery, Match, Standings } from '../data/types.ts';
import { isPhotoUrl } from '../gallery/paths.ts';
import { RateLimitedError, VersionConflictError, type ChangeSet, type DataStore, type PhotoFile, type Snapshot } from './datastore.ts';

/**
 * Keeps the published data in the GitHub repository the site is built from: every save is one commit
 * on the branch, so the next Pages build publishes it. A save that touches the gallery is committed through
 * the REST Git Data API from content stored beforehand with putBlob, so that no request carries more than one
 * photo; every other save is one createCommitOnBranch call of the GraphQL API with the files inline.
 */

export interface GitHubDataStoreOptions {
  /** Fine-grained personal access token with write access to the repository contents. */
  token: string;
  /** 'owner/name'. */
  repo: string;
  branch: string;
  fetch?: typeof fetch;
}

const ENDPOINT = 'https://api.github.com/graphql';
const REST = 'https://api.github.com';
const USER_AGENT = 'fdm-basket-admin';

const MATCHES_PATH = 'src/data/matches.json';
const STANDINGS_PATH = 'src/data/standings.json';
const BOXSCORES_DIR = 'src/data/boxscores';
const STATS_DIR = 'public/stats';
const GALLERY_PATH = 'src/data/gallery.json';
const PHOTOS_DIR = 'public/photos';

const CHANGE_KEYS = ['matches', 'standings', 'putBoxScores', 'removeBoxScores', 'putStatsPdfs', 'gallery', 'putPhotos', 'removePhotos'];
const GALLERY_KEYS = ['gallery', 'putPhotos', 'removePhotos'];

const SHA = /^[0-9a-f]{40}$/;

const HEAD_QUERY = `query($owner: String!, $name: String!, $ref: String!) {
  repository(owner: $owner, name: $name) { ref(qualifiedName: $ref) { target { oid } } }
}`;

const DATA_QUERY = `query($owner: String!, $name: String!, $matches: String!, $standings: String!, $boxScores: String!, $stats: String!, $gallery: String!, $photos: String!) {
  repository(owner: $owner, name: $name) {
    matches: object(expression: $matches) { ... on Blob { text isTruncated } }
    standings: object(expression: $standings) { ... on Blob { text isTruncated } }
    boxScores: object(expression: $boxScores) { ... on Tree { entries { name type object { ... on Blob { text isTruncated } } } } }
    stats: object(expression: $stats) { ... on Tree { entries { name type } } }
    gallery: object(expression: $gallery) { ... on Blob { text isTruncated } }
    photos: object(expression: $photos) { ... on Tree { entries { name type oid object { ... on Tree { entries { name type oid } } } } } }
  }
}`;

const COMMIT_MUTATION = `mutation($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid url } }
}`;

interface BlobNode {
  text: string | null;
  isTruncated: boolean;
}

interface TreeEntry {
  name: string;
  type: string;
  object?: BlobNode | null;
}

interface PhotoEntry {
  name: string;
  type: string;
  oid: string;
  object?: { entries?: { name: string; type: string; oid: string }[] } | null;
}

/** One file of a commit: text, bytes, content stored earlier with putBlob, or a deletion. */
type FileChange = { path: string } & ({ text: string } | { bytes: Uint8Array } | { blob: string } | { remove: true });

/** One entry of a REST tree: a file by content id, a text file inline, or a deletion (sha null). */
type RestTreeEntry = { path: string; mode: '100644'; type: 'blob' } & ({ sha: string | null } | { content: string });

/**
 * Every file under public/photos as a site address with its content id. Anything that is not a file of an
 * album folder is listed too (a folder as its path with a trailing slash), so the gallery rules report it.
 */
function photoFiles(entries: PhotoEntry[]): PhotoFile[] {
  const out: PhotoFile[] = [];
  for (const entry of entries) {
    const path = `/photos/${entry.name}`;
    if (entry.type !== 'tree') {
      out.push({ path, oid: entry.oid });
      continue;
    }
    for (const inner of entry.object?.entries ?? []) {
      out.push({ path: `${path}/${inner.name}${inner.type === 'tree' ? '/' : ''}`, oid: inner.oid });
    }
  }
  return out;
}

/** Repository path of a gallery file given as its site address; refuses anything else. */
function photoPath(url: unknown): string {
  if (typeof url !== 'string' || !isPhotoUrl(url)) throw new Error(`refusing to write the gallery file ${String(url).slice(0, 80)}`);
  return `public${url}`;
}

interface GraphQLError {
  type?: string;
  message?: string;
}

const isGame = (game: unknown): game is number => typeof game === 'number' && Number.isSafeInteger(game) && game > 0;

function gamePath(game: unknown, dir: string, extension: string): string {
  if (!isGame(game)) throw new Error(`refusing to write a file for game ${String(game).slice(0, 20)}`);
  return `${dir}/${game}.${extension}`;
}

/** Base64 of bytes, in chunks so that large files do not overflow the argument list. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const textToBase64 = (text: string) => bytesToBase64(new TextEncoder().encode(text));

/** The text of a box score file, as written by the statistics reader. */
export const serializeBoxScore = (box: BoxScore): string => JSON.stringify(box, null, 2) + '\n';

/** Whole seconds in a header, e.g. retry-after: 30; undefined when absent or not a number of seconds. */
function headerSeconds(response: Response, name: string): number | undefined {
  const value = response.headers.get(name)?.trim();
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
}

/**
 * GitHub's refusal of a request for being one of too many (its primary or secondary rate limit), or undefined for
 * any other answer. GitHub refuses with 429, or with 403 whose message names a rate limit or whose
 * x-ratelimit-remaining is 0; `limited` marks a refusal recognised otherwise. The wait is retry-after when given,
 * else the time until x-ratelimit-reset once nothing remains, else a minute as GitHub advises.
 */
function rateLimit(response: Response, reason: string, what: string, limited = false): RateLimitedError | undefined {
  const exhausted = response.headers.get('x-ratelimit-remaining')?.trim() === '0';
  if (!limited && response.status !== 429 && !(response.status === 403 && (exhausted || /rate limit/i.test(reason)))) return undefined;
  const reset = exhausted ? headerSeconds(response, 'x-ratelimit-reset') : undefined;
  const wait = Math.max(1, headerSeconds(response, 'retry-after') ?? (reset === undefined ? 60 : Math.ceil(reset - Date.now() / 1000)));
  // Nothing GitHub wrote goes into the message, so it cannot carry the token.
  return new RateLimitedError(wait, `GitHub: HTTP ${response.status} on ${what}, asked to slow down for ${wait} s`);
}

function blobText(node: BlobNode | null | undefined, path: string): string {
  if (!node) throw new Error(`GitHub: ${path} is missing`);
  if (node.text === null || node.isTruncated) throw new Error(`GitHub: ${path} could not be read as text`);
  return node.text;
}

export class GitHubDataStore implements DataStore {
  private readonly token: string;
  private readonly owner: string;
  private readonly name: string;
  private readonly repo: string;
  private readonly branch: string;
  private readonly send: (input: string, init: RequestInit) => Promise<Response>;

  constructor(options: GitHubDataStoreOptions) {
    const [owner, name, ...rest] = options.repo.split('/');
    const part = /^[A-Za-z0-9_.-]+$/;
    if (rest.length > 0 || !part.test(owner ?? '') || !part.test(name ?? '')) throw new Error('GitHub repository must be "owner/name"');
    if (!options.token) throw new Error('GitHub token is missing');
    this.token = options.token;
    this.owner = owner;
    this.name = name;
    this.repo = options.repo;
    this.branch = options.branch;
    // Called as a plain function: the Workers runtime rejects fetch invoked with another `this`.
    const custom = options.fetch;
    this.send = custom ? (input, init) => custom(input, init) : (input, init) => fetch(input, init);
  }

  async load(): Promise<Snapshot> {
    const head = await this.graphql<{ repository: { ref: { target: { oid: string } } | null } | null }>(HEAD_QUERY, {
      owner: this.owner,
      name: this.name,
      ref: `refs/heads/${this.branch}`,
    });
    const oid = head.repository?.ref?.target.oid;
    if (!oid || !/^[0-9a-f]{40}$/.test(oid)) throw new Error(`GitHub: branch ${this.branch} not found`);

    // Every file is read at the same commit, so the snapshot is consistent even if the branch moves meanwhile.
    const data = await this.graphql<{
      repository: {
        matches: BlobNode | null;
        standings: BlobNode | null;
        boxScores: { entries: TreeEntry[] } | null;
        stats: { entries: TreeEntry[] } | null;
        gallery: BlobNode | null;
        photos: { entries: PhotoEntry[] } | null;
      } | null;
    }>(DATA_QUERY, {
      owner: this.owner,
      name: this.name,
      matches: `${oid}:${MATCHES_PATH}`,
      standings: `${oid}:${STANDINGS_PATH}`,
      boxScores: `${oid}:${BOXSCORES_DIR}`,
      stats: `${oid}:${STATS_DIR}`,
      gallery: `${oid}:${GALLERY_PATH}`,
      photos: `${oid}:${PHOTOS_DIR}`,
    });
    const repository = data.repository;
    if (!repository) throw new Error('GitHub: repository not found');

    const boxScores: Record<number, BoxScore> = {};
    for (const entry of repository.boxScores?.entries ?? []) {
      const m = /^(\d+)\.json$/.exec(entry.name);
      if (!m || entry.type !== 'blob') continue;
      boxScores[Number(m[1])] = JSON.parse(blobText(entry.object, `${BOXSCORES_DIR}/${entry.name}`)) as BoxScore;
    }
    const statsPaths = (repository.stats?.entries ?? []).flatMap((entry) =>
      entry.type === 'blob' && /^\d+\.pdf$/.test(entry.name) ? [`/stats/${entry.name}`] : [],
    );

    return {
      matches: JSON.parse(blobText(repository.matches, MATCHES_PATH)) as Match[],
      standings: JSON.parse(blobText(repository.standings, STANDINGS_PATH)) as Standings,
      boxScores,
      statsPaths,
      gallery: JSON.parse(blobText(repository.gallery, GALLERY_PATH)) as Gallery,
      photoFiles: photoFiles(repository.photos?.entries ?? []),
      version: oid,
    };
  }

  async save(changes: ChangeSet, expectedVersion: string, message: string): Promise<{ version: string; url?: string }> {
    const files: FileChange[] = [];

    const unknown = Object.keys(changes).filter((key) => !CHANGE_KEYS.includes(key));
    if (unknown.length > 0) throw new Error(`refusing to save unknown changes: ${unknown.join(', ').slice(0, 100)}`);
    if (changes.matches) files.push({ path: MATCHES_PATH, text: serializeMatches(changes.matches) });
    if (changes.standings) files.push({ path: STANDINGS_PATH, text: serializeStandings(changes.standings) });
    for (const box of changes.putBoxScores ?? []) files.push({ path: gamePath(box.game, BOXSCORES_DIR, 'json'), text: serializeBoxScore(box) });
    for (const game of changes.removeBoxScores ?? []) files.push({ path: gamePath(game, BOXSCORES_DIR, 'json'), remove: true });
    for (const { game, content } of changes.putStatsPdfs ?? []) {
      if (!(content instanceof Uint8Array)) throw new Error(`refusing to write statistics of game ${game} that are not bytes`);
      files.push({ path: gamePath(game, STATS_DIR, 'pdf'), bytes: content });
    }
    if (changes.gallery) files.push({ path: GALLERY_PATH, text: serializeGallery(changes.gallery) });
    for (const { path, blob } of changes.putPhotos ?? []) {
      if (typeof blob !== 'string' || !SHA.test(blob)) throw new Error(`refusing to write ${String(path).slice(0, 80)} from content that is not a git id`);
      files.push({ path: photoPath(path), blob });
    }
    for (const path of changes.removePhotos ?? []) files.push({ path: photoPath(path), remove: true });

    const paths = files.map((f) => f.path);
    if (paths.length === 0) throw new Error('nothing to save');
    if (new Set(paths).size !== paths.length) throw new Error('refusing to save a file twice in one commit');
    if (!SHA.test(expectedVersion)) throw new Error('the expected version is not a commit id');

    const newline = message.indexOf('\n');
    const headline = (newline < 0 ? message : message.slice(0, newline)).trim();
    const body = newline < 0 ? '' : message.slice(newline + 1).trim();
    if (!headline) throw new Error('the commit message is empty');

    const gallery = GALLERY_KEYS.some((key) => Object.hasOwn(changes, key));
    return gallery ? this.commitFromBlobs(files, expectedVersion, headline, body) : this.commitInline(files, expectedVersion, headline, body);
  }

  async putBlob(base64: string): Promise<string> {
    // The admin API has checked the characters already; scanning a photo twice would cost processor time.
    if (typeof base64 !== 'string' || base64.length === 0 || base64.length % 4 !== 0) throw new Error('refusing to store content that is not base64');
    const { sha } = await this.rest<{ sha?: unknown }>('POST', 'git/blobs', { content: base64, encoding: 'base64' });
    if (typeof sha !== 'string' || !SHA.test(sha)) throw new Error('GitHub: the stored content has no id');
    return sha;
  }

  /** One createCommitOnBranch call with every file inline; the branch must still be at the expected commit. */
  private async commitInline(files: FileChange[], expectedVersion: string, headline: string, body: string): Promise<{ version: string; url?: string }> {
    const additions: { path: string; contents: string }[] = [];
    const deletions: { path: string }[] = [];
    for (const f of files) {
      if ('remove' in f) deletions.push({ path: f.path });
      else if ('text' in f) additions.push({ path: f.path, contents: textToBase64(f.text) });
      else if ('bytes' in f) additions.push({ path: f.path, contents: bytesToBase64(f.bytes) });
      else throw new Error(`refusing to write ${f.path} from stored content outside a gallery change`);
    }
    const data = await this.graphql<{ createCommitOnBranch: { commit: { oid: string; url: string } } | null }>(COMMIT_MUTATION, {
      input: {
        branch: { repositoryNameWithOwner: this.repo, branchName: this.branch },
        expectedHeadOid: expectedVersion,
        message: body ? { headline, body } : { headline },
        fileChanges: { additions, deletions },
      },
    });
    const commit = data.createCommitOnBranch?.commit;
    if (!commit) throw new Error('GitHub: the commit was not created');
    return { version: commit.oid, url: commit.url };
  }

  /**
   * A tree on top of the expected commit, a commit with that tree and the expected commit as its parent,
   * then a move of the branch that GitHub refuses unless it is a fast-forward: four requests whatever the size.
   */
  private async commitFromBlobs(files: FileChange[], expectedVersion: string, headline: string, body: string): Promise<{ version: string; url?: string }> {
    const tree: RestTreeEntry[] = files.map((f) => {
      const entry = { path: f.path, mode: '100644', type: 'blob' } as const;
      if ('remove' in f) return { ...entry, sha: null };
      if ('blob' in f) return { ...entry, sha: f.blob };
      if ('text' in f) return { ...entry, content: f.text };
      throw new Error(`refusing to write the binary file ${f.path} in a gallery change`);
    });

    const parent = await this.rest<{ tree?: { sha?: unknown } }>('GET', `git/commits/${expectedVersion}`);
    const baseTree = parent.tree?.sha;
    if (typeof baseTree !== 'string' || !SHA.test(baseTree)) throw new Error('GitHub: the expected commit has no tree');

    const created = await this.rest<{ sha?: unknown }>('POST', 'git/trees', { base_tree: baseTree, tree });
    if (typeof created.sha !== 'string' || !SHA.test(created.sha)) throw new Error('GitHub: the tree was not created');

    const commit = await this.rest<{ sha?: unknown; html_url?: unknown }>('POST', 'git/commits', {
      message: body ? `${headline}\n\n${body}` : headline,
      tree: created.sha,
      parents: [expectedVersion],
    });
    if (typeof commit.sha !== 'string' || !SHA.test(commit.sha)) throw new Error('GitHub: the commit was not created');

    // Without force GitHub moves the branch only if it still is at the parent: "Update is not a fast forward" otherwise.
    await this.rest('PATCH', `git/refs/heads/${this.branch}`, { sha: commit.sha, force: false }, (status, text) =>
      status === 422 && /not a fast.forward/i.test(text) ? new VersionConflictError() : undefined,
    );
    return { version: commit.sha, url: typeof commit.html_url === 'string' ? commit.html_url : undefined };
  }

  /** One call of the REST API of the repository; `conflict` may turn a refusal into a specific error. */
  private async rest<T>(method: string, path: string, body?: unknown, conflict?: (status: number, text: string) => Error | undefined): Promise<T> {
    let response: Response;
    try {
      response = await this.send(`${REST}/repos/${this.owner}/${this.name}/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          'User-Agent': USER_AGENT,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      // The cause is left out: a malformed token could show up in the runtime's message about the header.
      throw new Error(`GitHub: request failed (${error instanceof Error ? error.name : 'unknown error'})`);
    }
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      const specific = conflict?.(response.status, text);
      if (specific) throw specific;
      const route = `${method} ${path.split('/').slice(0, 2).join('/')}`;
      const limited = rateLimit(response, text, route);
      if (limited) throw limited;
      let reason = '';
      try {
        const message = (JSON.parse(text) as { message?: unknown }).message;
        if (typeof message === 'string') reason = ` - ${message.slice(0, 300)}`;
      } catch {
        // Not JSON: the status alone is reported.
      }
      throw new Error(this.redact(`GitHub: HTTP ${response.status} on ${route}${reason}`));
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`GitHub: unreadable answer (HTTP ${response.status})`);
    }
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await this.send(ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `bearer ${this.token}`,
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query, variables }),
      });
    } catch (error) {
      // The cause is left out: a malformed token could show up in the runtime's message about the header.
      throw new Error(`GitHub: request failed (${error instanceof Error ? error.name : 'unknown error'})`);
    }

    let payload: { data?: T | null; errors?: GraphQLError[]; message?: unknown } | undefined;
    try {
      payload = (await response.json()) as typeof payload;
    } catch {
      payload = undefined;
    }
    const errors = payload?.errors ?? [];
    // createCommitOnBranch answers a moved branch with
    //   { "type": "STALE_DATA", "message": "Expected branch to point to \"<oid>\" but it did not. Pull and try again." }
    // Either marker means the stored data changed after it was loaded.
    if (errors.some((e) => e.type === 'STALE_DATA' || /expected branch to point to/i.test(e.message ?? ''))) {
      throw new VersionConflictError();
    }
    // A refusal for too many requests comes as an HTTP status with a message, or as a RATE_LIMITED error.
    const reason = `${typeof payload?.message === 'string' ? payload.message : ''}${describeErrors(errors)}`;
    const limited = rateLimit(response, reason, 'GraphQL', errors.some((e) => e.type === 'RATE_LIMITED'));
    if (limited) throw limited;
    if (!response.ok) throw new Error(this.redact(`GitHub: HTTP ${response.status}${describeErrors(errors)}`));
    if (errors.length > 0) throw new Error(this.redact(`GitHub: GraphQL error${describeErrors(errors)}`));
    if (!payload?.data) throw new Error(`GitHub: response without data (HTTP ${response.status})`);
    return payload.data;
  }

  /** Never lets the token into a message, whatever GitHub echoes back. */
  private redact(text: string): string {
    return text.split(this.token).join('[redacted]');
  }
}

function describeErrors(errors: GraphQLError[]): string {
  if (errors.length === 0) return '';
  const text = errors.map((e) => (e.type ? `${e.type}: ${e.message ?? ''}` : (e.message ?? ''))).join('; ');
  return ` - ${text.slice(0, 500)}`;
}
