import { VersionConflictError, type ChangeSet, type DataStore, type Snapshot } from './datastore.ts';
import { gitBlobSha } from './git-sha.ts';

export interface SavedChange {
  changes: ChangeSet;
  message: string;
  version: string;
}

/** A data store that keeps everything in memory, for tests. */
export class MemoryDataStore implements DataStore {
  private state: Snapshot;
  private counter: number;

  /** Statistics files by game number. */
  readonly pdfs = new Map<number, Uint8Array>();
  /** Content stored with putBlob, by its git id; the files of the gallery refer to it. */
  readonly blobs = new Map<string, Uint8Array>();
  /** Changes saved through save(), in order. */
  readonly saves: SavedChange[] = [];
  loads = 0;
  /** Runs at the start of every save(), before the version check: simulates a write by someone else after load(). */
  beforeSave?: (store: MemoryDataStore) => void;

  constructor(initial: Snapshot) {
    this.state = structuredClone(initial);
    this.counter = Number.parseInt(initial.version, 10) || 0;
    this.state.version = String(this.counter);
  }

  async load(): Promise<Snapshot> {
    this.loads++;
    return structuredClone(this.state);
  }

  async save(changes: ChangeSet, expectedVersion: string, message: string): Promise<{ version: string }> {
    this.beforeSave?.(this);
    if (expectedVersion !== this.state.version) throw new VersionConflictError();
    const version = this.commit(changes);
    this.saves.push({ changes, message, version });
    return { version };
  }

  async putBlob(base64: string): Promise<string> {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const sha = await gitBlobSha(bytes);
    this.blobs.set(sha, bytes);
    return sha;
  }

  /** The content of a published gallery file, e.g. '/photos/<album>/<photo>.jpg', when it was stored here. */
  photo(path: string): Uint8Array | undefined {
    const file = this.state.photoFiles.find((f) => f.path === path);
    return file && this.blobs.get(file.oid);
  }

  /** Applies the changes and moves to the next version, without a version check. */
  commit(changes: ChangeSet): string {
    // Like GitHub, a file can only be made of content that was stored before.
    const unknown = (changes.putPhotos ?? []).find((p) => !this.blobs.has(p.blob));
    if (unknown) throw new Error(`no stored content ${unknown.blob} for ${unknown.path}`);
    const next = structuredClone(this.state);
    if (changes.matches) next.matches = structuredClone(changes.matches);
    if (changes.standings) next.standings = structuredClone(changes.standings);
    for (const box of changes.putBoxScores ?? []) next.boxScores[box.game] = structuredClone(box);
    for (const game of changes.removeBoxScores ?? []) delete next.boxScores[game];
    for (const { game, content } of changes.putStatsPdfs ?? []) {
      const path = `/stats/${game}.pdf`;
      if (!next.statsPaths.includes(path)) next.statsPaths.push(path);
      this.pdfs.set(game, content);
    }
    if (changes.gallery) next.gallery = structuredClone(changes.gallery);
    const removed = new Set(changes.removePhotos ?? []);
    const put = new Map((changes.putPhotos ?? []).map((p) => [p.path, p.blob]));
    next.photoFiles = [
      ...next.photoFiles.filter((f) => !removed.has(f.path) && !put.has(f.path)),
      ...[...put].map(([path, oid]) => ({ path, oid })),
    ];
    this.counter++;
    next.version = String(this.counter);
    this.state = next;
    return next.version;
  }
}
