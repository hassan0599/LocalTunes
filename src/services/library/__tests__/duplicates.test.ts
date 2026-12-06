/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

import { addToPlaylist, createPlaylist, listPlaylistTracks } from '@/db/playlists';
import { insertTrack, markPlayed, type Track } from '@/db/queries';
import { migrate } from '@/db/schema';
import { listHistory } from '@/db/stats';
import { openTestDb } from '@/db/testing/nodeDb';

import { compareCopies, findDuplicates, isLossless, mergeDuplicateRows, type DupTrack } from '../duplicates';

let nextId = 1;
const T = (over: Partial<DupTrack>): DupTrack => ({
  id: nextId++,
  title: 'Song',
  artist: 'Artist',
  album: null,
  duration_ms: 200_000,
  file_uri: `file:///m/${nextId}.mp3`,
  artwork_uri: null,
  play_count: 0,
  added_at: 1000,
  source: 'device',
  ...over,
});

describe('findDuplicates', () => {
  it('groups the same artist and title, ignoring case, accents and remaster notes', () => {
    const a = T({ title: 'Blue in Green', artist: 'Miles Davis' });
    const b = T({ title: 'blue in green (Remastered 2009)', artist: 'MILES DAVIS' });
    const c = T({ title: 'Blue In Green', artist: 'Bill Evans' });
    const groups = findDuplicates([a, b, c]);
    expect(groups).toHaveLength(1);
    expect(groups[0].tracks.map((t) => t.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('keeps different versions apart: live, remix, very different lengths', () => {
    const studio = T({ title: 'Song' });
    const live = T({ title: 'Song (Live)' });
    const remix = T({ title: 'Song (Club Remix)' });
    const long = T({ title: 'Song', duration_ms: 260_000 });
    expect(findDuplicates([studio, live, remix, long])).toEqual([]);
  });

  it('allows a few seconds of difference in length, without chaining further', () => {
    const a = T({ duration_ms: 200_000 });
    const b = T({ duration_ms: 202_500 });
    const c = T({ duration_ms: 205_000 }); // 5 s from a: a separate group with nothing else
    const groups = findDuplicates([a, b, c]);
    expect(groups.map((g) => g.tracks.map((t) => t.id).sort())).toEqual([[a.id, b.id].sort()]);
  });

  it('never groups songs without an artist or a known length', () => {
    expect(findDuplicates([T({ artist: null }), T({ artist: null })])).toEqual([]);
    expect(findDuplicates([T({ duration_ms: null }), T({ duration_ms: null })])).toEqual([]);
  });

  it('suggests lossless, then higher bitrate, then cover art, then most played', () => {
    const mp3 = T({ file_uri: 'file:///a.mp3' });
    const flac = T({ file_uri: 'file:///a.FLAC' });
    expect(findDuplicates([mp3, flac])[0].tracks[0].id).toBe(flac.id);

    const small = T({});
    const big = T({});
    const sizes = new Map([
      [small.id, 3_000_000],
      [big.id, 8_000_000],
    ]);
    expect(findDuplicates([small, big], sizes)[0].tracks[0].id).toBe(big.id);

    const plain = T({ play_count: 9 });
    const withArt = T({ artwork_uri: 'file:///c.jpg' });
    expect(findDuplicates([plain, withArt])[0].tracks[0].id).toBe(withArt.id);

    const fewer = T({ play_count: 1 });
    const more = T({ play_count: 5 });
    expect(compareCopies(more, fewer)).toBeLessThan(0);
  });

  it('ignores tiny size differences (tags) and falls back to the older copy', () => {
    const older = T({ added_at: 1 });
    const newer = T({ added_at: 2 });
    const sizes = new Map([
      [older.id, 5_000_000],
      [newer.id, 5_100_000],
    ]);
    expect(findDuplicates([newer, older], sizes)[0].tracks[0].id).toBe(older.id);
  });

  it('detects lossless files by extension', () => {
    expect(isLossless('file:///x/Song.flac')).toBe(true);
    expect(isLossless('file:///x/Song.wav?x=1')).toBe(true);
    expect(isLossless('file:///x/Song.m4a')).toBe(false);
  });
});

describe('mergeDuplicateRows', () => {
  async function setup() {
    const db = openTestDb();
    await migrate(db);
    const add = (title: string) => insertTrack(db, { title, artist: 'A', duration_ms: 1000, file_uri: `file:///${title}.mp3`, source: 'imported' });
    return { db, keep: await add('keep'), dup1: await add('dup1'), dup2: await add('dup2') };
  }

  it('moves playlist entries, history and play counts to the kept song, then deletes the others', async () => {
    const { db, keep, dup1, dup2 } = await setup();
    const pl = await createPlaylist(db, 'Mix');
    await addToPlaylist(db, pl, [dup1, keep, dup2]);
    await markPlayed(db, dup1, 500);
    await markPlayed(db, dup1, 900);
    await markPlayed(db, keep, 100);
    await db.runAsync("INSERT INTO lyrics (track_id, plain, source, fetched_at) VALUES (?, 'words', 'lrclib', 1)", dup2);

    await mergeDuplicateRows(db, keep, [dup1, dup2, keep]);

    expect((await listPlaylistTracks(db, pl)).map((t) => t.id)).toEqual([keep, keep, keep]);
    expect((await listHistory(db)).map((h) => [h.id, h.played_at])).toEqual([
      [keep, 900],
      [keep, 500],
      [keep, 100],
    ]);
    const kept = await db.getFirstAsync<Track>('SELECT * FROM tracks WHERE id = ?', keep);
    expect(kept).toMatchObject({ play_count: 3, last_played_at: 900 });
    expect(await db.getAllAsync('SELECT id FROM tracks ORDER BY id')).toEqual([{ id: keep }]);
    expect(await db.getAllAsync('SELECT track_id, plain FROM lyrics')).toEqual([{ track_id: keep, plain: 'words' }]);
  });

  it('keeps the kept song’s own lyrics and never-played state', async () => {
    const { db, keep, dup1 } = await setup();
    await db.runAsync("INSERT INTO lyrics (track_id, plain, source, fetched_at) VALUES (?, 'mine', 'embedded', 1), (?, 'theirs', 'lrclib', 1)", keep, dup1);
    await mergeDuplicateRows(db, keep, [dup1]);
    expect(await db.getAllAsync('SELECT track_id, plain FROM lyrics')).toEqual([{ track_id: keep, plain: 'mine' }]);
    expect(await db.getFirstAsync('SELECT play_count, last_played_at FROM tracks WHERE id = ?', keep)).toEqual({ play_count: 0, last_played_at: null });
  });
});
