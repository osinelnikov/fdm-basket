import type { BoxScore, Gallery, Match, Standings } from '../data/types.ts';

/** A published gallery file and the git id of its content, which equals that of an identical upload. */
export interface PhotoFile {
  /** Site address, e.g. '/photos/2026-11-30-derby/a1b2c3d4e5.jpg'. */
  path: string;
  oid: string;
}

/** Everything the admin commands need to know about the published data. */
export interface Snapshot {
  matches: Match[];
  standings: Standings;
  /** Detailed box scores by game number. */
  boxScores: Record<number, BoxScore>;
  /** Published statistics files, e.g. '/stats/310.pdf'. */
  statsPaths: string[];
  gallery: Gallery;
  /** Every file under /photos. */
  photoFiles: PhotoFile[];
  /** Opaque marker of the stored state, compared when saving. */
  version: string;
}

/** Changes in domain terms; absent fields are untouched. */
export interface ChangeSet {
  /** The whole new list of matches. */
  matches?: Match[];
  standings?: Standings;
  putBoxScores?: BoxScore[];
  removeBoxScores?: number[];
  putStatsPdfs?: { game: number; content: Uint8Array }[];
  /** The whole new gallery. */
  gallery?: Gallery;
  /** Gallery files whose content was stored earlier with putBlob: site address and the id putBlob returned. */
  putPhotos?: { path: string; blob: string }[];
  /** Site addresses of gallery files to delete. */
  removePhotos?: string[];
}

/** The stored data changed after it was loaded. */
export class VersionConflictError extends Error {
  constructor(message = 'The stored data changed since it was loaded') {
    super(message);
    this.name = 'VersionConflictError';
  }
}

/** The store refused the request because too many were sent; it may be tried again after `retryAfter` seconds. */
export class RateLimitedError extends Error {
  /** Whole seconds to wait, at least 1. */
  readonly retryAfter: number;

  constructor(retryAfter: number, message = 'The store asks to slow down') {
    super(message);
    this.name = 'RateLimitedError';
    this.retryAfter = Number.isFinite(retryAfter) ? Math.max(1, Math.ceil(retryAfter)) : 60;
  }
}

export interface DataStore {
  load(): Promise<Snapshot>;
  /** Atomically applies the changes if the stored version is still `expectedVersion`; otherwise throws VersionConflictError. */
  save(changes: ChangeSet, expectedVersion: string, message: string): Promise<{ version: string; url?: string }>;
  /**
   * Stores file content given as base64, without publishing it, and returns its git id for putPhotos.
   * Content that no save ever refers to is discarded by the store in due course.
   */
  putBlob(base64: string): Promise<string>;
}
