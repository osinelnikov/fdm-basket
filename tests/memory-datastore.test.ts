import { describe, expect, it } from 'vitest';
import { gitBlobSha } from '../src/admin/git-sha.ts';
import { MemoryDataStore } from '../src/admin/memory-datastore.ts';
import { MATCHES, STANDINGS } from './fixtures/data.ts';

const ALBUM = '2026-10-21-perignano';
const PROBE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new TextEncoder().encode('probe-jpeg')]);

describe('gitBlobSha', () => {
  it('gives the id git and GitHub give the same content', async () => {
    // `printf '\xff\xd8\xff\xe0probe-jpeg' | git hash-object --stdin`, also returned by GitHub for this content.
    expect(await gitBlobSha(PROBE)).toBe('0fed30790485daedc78eb30c358507e7bb82a99d');
    // `printf "" | git hash-object --stdin`
    expect(await gitBlobSha(new Uint8Array())).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
  });
});

describe('MemoryDataStore gallery files', () => {
  const store = () =>
    new MemoryDataStore({
      matches: structuredClone(MATCHES),
      standings: structuredClone(STANDINGS),
      boxScores: {},
      statsPaths: [],
      gallery: { albums: [] },
      photoFiles: [],
      version: '0',
    });
  const path = `/photos/${ALBUM}/aaaaaaaaaa.jpg`;

  it('publishes stored content under its path and removes it again', async () => {
    const s = store();
    const blob = await s.putBlob(Buffer.from(PROBE).toString('base64'));
    expect(blob).toBe('0fed30790485daedc78eb30c358507e7bb82a99d');

    await s.save({ putPhotos: [{ path, blob }] }, '0', 'admin: photo');
    expect((await s.load()).photoFiles).toEqual([{ path, oid: blob }]);
    expect(s.photo(path)).toEqual(PROBE);

    await s.save({ removePhotos: [path] }, '1', 'admin: no photo');
    expect((await s.load()).photoFiles).toEqual([]);
    expect(s.photo(path)).toBeUndefined();
  });

  it('refuses a file made of content that was never stored, and keeps its version', async () => {
    const s = store();
    await expect(s.save({ putPhotos: [{ path, blob: 'f'.repeat(40) }] }, '0', 'admin: photo')).rejects.toThrow('no stored content');
    expect((await s.load()).version).toBe('0');
  });
});
