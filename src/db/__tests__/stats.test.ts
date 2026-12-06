/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

import { cleanGenre, deleteTrack, insertTrack, markPlayed, updateTrackInfo } from '../queries';
import { migrate } from '../schema';
import { clearHistory, formatListened, getStats, listHistory, periodStart, timeAgo } from '../stats';
import { openTestDb } from '../testing/nodeDb';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 5, 15, 12, 0, 0); // 15 June 2026, local time

async function setup() {
  const db = openTestDb();
  await migrate(db);
  const add = (title: string, artist: string | null, album: string | null, duration_ms = 60_000) =>
    insertTrack(db, { title, artist, album, duration_ms, file_uri: `file:///${title}.mp3`, source: 'imported' });
  const id = {
    a: await add('A', 'Miles', 'Kind of Blue'),
    b: await add('B', 'Miles', 'Kind of Blue'),
    c: await add('C', 'Nina', 'Pastel Blues', 120_000),
    d: await add('D', null, null),
  };
  return { db, id };
}

describe('listening history', () => {
  it('records every play with its time and counts it on the song', async () => {
    const { db, id } = await setup();
    await markPlayed(db, id.a, 100);
    await markPlayed(db, id.a, 200);
    await markPlayed(db, id.c, 300);
    const history = await listHistory(db);
    expect(history.map((h) => [h.title, h.played_at])).toEqual([
      ['C', 300],
      ['A', 200],
      ['A', 100],
    ]);
    const row = await db.getFirstAsync<{ play_count: number; last_played_at: number }>('SELECT play_count, last_played_at FROM tracks WHERE id = ?', id.a);
    expect(row).toEqual({ play_count: 2, last_played_at: 200 });
  });

  it('drops a deleted song from the history', async () => {
    const { db, id } = await setup();
    await markPlayed(db, id.a, 100);
    await markPlayed(db, id.b, 200);
    await deleteTrack(db, id.a);
    expect((await listHistory(db)).map((h) => h.title)).toEqual(['B']);
  });

  it('clearing the history keeps play counts', async () => {
    const { db, id } = await setup();
    await markPlayed(db, id.a, 100);
    await clearHistory(db);
    expect(await listHistory(db)).toEqual([]);
    expect((await getStats(db, 'all', NOW)).summary.plays).toBe(1);
  });
});

describe('getStats', () => {
  it('counts only plays inside the period', async () => {
    const { db, id } = await setup();
    const t = NOW.getTime();
    await markPlayed(db, id.a, t - 1 * DAY);
    await markPlayed(db, id.a, t - 2 * DAY);
    await markPlayed(db, id.b, t - 3 * DAY);
    await markPlayed(db, id.c, t - 20 * DAY);
    await markPlayed(db, id.c, t - 400 * DAY);

    const week = await getStats(db, 'week', NOW);
    expect(week.summary).toEqual({ plays: 3, listenedMs: 180_000, songs: 2, artists: 1 });
    expect(week.topTracks.map((s) => [s.title, s.plays])).toEqual([
      ['A', 2],
      ['B', 1],
    ]);
    expect(week.topArtists).toEqual([{ artist: 'Miles', plays: 3, songs: 2 }]);
    expect(week.topAlbums.map((a) => [a.album, a.artist, a.plays])).toEqual([['Kind of Blue', 'Miles', 3]]);

    const month = await getStats(db, 'month', NOW);
    expect(month.summary.plays).toBe(4);
    expect(month.topArtists.map((a) => [a.artist, a.plays])).toEqual([
      ['Miles', 3],
      ['Nina', 1],
    ]);

    const all = await getStats(db, 'all', NOW);
    expect(all.summary).toEqual({ plays: 5, listenedMs: 3 * 60_000 + 2 * 120_000, songs: 3, artists: 2 });
  });

  it('all time uses play counts, so plays from before the history still count', async () => {
    const { db, id } = await setup();
    await db.runAsync('UPDATE tracks SET play_count = 7 WHERE id = ?', id.d);
    const all = await getStats(db, 'all', NOW);
    expect(all.topTracks.map((s) => [s.title, s.plays])).toEqual([['D', 7]]);
    expect(all.topArtists).toEqual([]); // no artist tag
    expect((await getStats(db, 'year', NOW)).summary.plays).toBe(0);
  });

  it('groups artists case-insensitively and follows edits', async () => {
    const { db, id } = await setup();
    await updateTrackInfo(db, [id.c], { artist: 'MILES' });
    await markPlayed(db, id.a, NOW.getTime() - 1000);
    await markPlayed(db, id.c, NOW.getTime() - 1000);
    const week = await getStats(db, 'week', NOW);
    expect(week.topArtists).toHaveLength(1);
    expect(week.topArtists[0].plays).toBe(2);
    expect(week.summary.artists).toBe(1);
  });

  it('returns zeros for an empty period', async () => {
    const { db } = await setup();
    expect((await getStats(db, 'week', NOW)).summary).toEqual({ plays: 0, listenedMs: 0, songs: 0, artists: 0 });
  });
});

describe('helpers', () => {
  it('starts "this year" on 1 January, local time', () => {
    expect(periodStart('year', NOW)).toBe(new Date(2026, 0, 1).getTime());
    expect(periodStart('week', NOW)).toBe(NOW.getTime() - 7 * DAY);
    expect(periodStart('all', NOW)).toBeNull();
  });

  it('formats listening time', () => {
    expect(formatListened(0)).toBe('0 min');
    expect(formatListened(20_000)).toBe('under a minute');
    expect(formatListened(45 * 60_000)).toBe('45 min');
    expect(formatListened(120 * 60_000)).toBe('2 h');
    expect(formatListened(200 * 60_000)).toBe('3 h 20 min');
  });

  it('describes how long ago a play was', () => {
    const now = NOW.getTime();
    expect(timeAgo(now - 10_000, now)).toBe('Just now');
    expect(timeAgo(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(timeAgo(now - 3 * 3600_000, now)).toBe('3 h ago');
    expect(timeAgo(now - 1.5 * DAY, now)).toBe('1 day ago');
    expect(timeAgo(now - 4 * DAY, now)).toBe('4 days ago');
  });
});

describe('updateTrackInfo', () => {
  it('changes only the given fields, marks songs as edited and updates search', async () => {
    const { db, id } = await setup();
    expect(await updateTrackInfo(db, [id.a, id.b], { album: 'Kind of Blue (Legacy)', genre: 'Jazz' })).toBe(2);
    const rows = await db.getAllAsync<{ title: string; artist: string; album: string; genre: string; edited: number }>(
      'SELECT title, artist, album, genre, edited FROM tracks WHERE id IN (?, ?) ORDER BY id',
      id.a,
      id.b,
    );
    expect(rows).toEqual([
      { title: 'A', artist: 'Miles', album: 'Kind of Blue (Legacy)', genre: 'Jazz', edited: 1 },
      { title: 'B', artist: 'Miles', album: 'Kind of Blue (Legacy)', genre: 'Jazz', edited: 1 },
    ]);
    const hits = await db.getAllAsync<{ rowid: number }>("SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH 'legacy'");
    expect(hits.map((h) => h.rowid).sort()).toEqual([id.a, id.b].sort());
  });

  it('clears a field set to null and refuses an empty title', async () => {
    const { db, id } = await setup();
    await updateTrackInfo(db, [id.c], { album: null, track_no: 4 });
    expect(await db.getFirstAsync('SELECT album, track_no FROM tracks WHERE id = ?', id.c)).toEqual({ album: null, track_no: 4 });
    await expect(updateTrackInfo(db, [id.c], { title: '   ' })).rejects.toThrow('title');
  });
});

describe('cleanGenre', () => {
  it('trims, drops empties and repeats', () => {
    expect(cleanGenre('jazz ,  Swing,,Jazz')).toBe('jazz, Swing');
    expect(cleanGenre(' , ')).toBeNull();
  });
});

describe('updateTrackInfo and lyrics', () => {
  it('forgets online lyrics when the title or artist changes, keeps the file’s own', async () => {
    const { db, id } = await setup();
    await db.runAsync("INSERT INTO lyrics (track_id, plain, source, fetched_at) VALUES (?, 'x', 'lrclib', 1), (?, 'y', 'embedded', 1), (?, NULL, 'none', 1)", id.a, id.b, id.c);
    await updateTrackInfo(db, [id.a, id.b, id.c], { genre: 'Jazz' });
    expect((await db.getAllAsync('SELECT track_id FROM lyrics')).length).toBe(3);
    await updateTrackInfo(db, [id.a, id.b, id.c], { artist: 'New' });
    expect(await db.getAllAsync<{ track_id: number }>('SELECT track_id FROM lyrics')).toEqual([{ track_id: id.b }]);
  });
});
