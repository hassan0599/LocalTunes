/**
 * Listening stats from the `plays` history (one row per play, kept since schema v7).
 * "All time" uses each song's play count instead, so plays from before the history was
 * kept still count there.
 */
import type { SQLiteDatabase } from 'expo-sqlite';

import type { Track } from './queries';

export type StatsPeriod = 'week' | 'month' | 'year' | 'all';

export const STATS_PERIODS: { value: StatsPeriod; label: string }[] = [
  { value: 'week', label: '7 days' },
  { value: 'month', label: '30 days' },
  { value: 'year', label: 'This year' },
  { value: 'all', label: 'All time' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Start of the period (ms), or null for all time. "This year" starts on 1 January, local time. */
export function periodStart(period: StatsPeriod, now: Date): number | null {
  switch (period) {
    case 'week':
      return now.getTime() - 7 * DAY_MS;
    case 'month':
      return now.getTime() - 30 * DAY_MS;
    case 'year':
      return new Date(now.getFullYear(), 0, 1).getTime();
    case 'all':
      return null;
  }
}

export interface StatsSummary {
  plays: number;
  /** Sum of the played songs' lengths (a play counts as the whole song). */
  listenedMs: number;
  songs: number;
  artists: number;
}

export type TopTrack = Track & { plays: number };

export interface TopArtist {
  artist: string;
  plays: number;
  songs: number;
}

export interface TopAlbum {
  album: string;
  artist: string | null;
  plays: number;
  artwork_uri: string | null;
}

export interface Stats {
  summary: StatsSummary;
  topTracks: TopTrack[];
  topArtists: TopArtist[];
  topAlbums: TopAlbum[];
}

export type HistoryEntry = Track & { played_at: number; play_id: number };

type Param = string | number | null;

/** A `pc(track_id, n)` CTE: plays per song in the period, plus its parameters. */
function playCounts(start: number | null): { cte: string; params: Param[] } {
  if (start == null) {
    return { cte: 'pc AS (SELECT id AS track_id, play_count AS n FROM tracks WHERE play_count > 0)', params: [] };
  }
  return {
    cte: 'pc AS (SELECT track_id, COUNT(*) AS n FROM plays WHERE played_at >= ? GROUP BY track_id)',
    params: [start],
  };
}

export async function getStats(db: SQLiteDatabase, period: StatsPeriod, now = new Date(), limit = 10): Promise<Stats> {
  const { cte, params } = playCounts(periodStart(period, now));

  const row = await db.getFirstAsync<{ plays: number | null; listened_ms: number | null; songs: number; artists: number }>(
    `WITH ${cte}
     SELECT SUM(pc.n) AS plays, SUM(pc.n * COALESCE(t.duration_ms, 0)) AS listened_ms,
            COUNT(*) AS songs, COUNT(DISTINCT lower(t.artist)) AS artists
     FROM pc JOIN tracks t ON t.id = pc.track_id`,
    ...params,
  );

  const topTracks = await db.getAllAsync<TopTrack>(
    `WITH ${cte}
     SELECT t.*, pc.n AS plays FROM pc JOIN tracks t ON t.id = pc.track_id
     ORDER BY pc.n DESC, t.last_played_at DESC, t.title COLLATE NOCASE
     LIMIT ?`,
    ...params,
    limit,
  );

  const topArtists = await db.getAllAsync<TopArtist>(
    `WITH ${cte}
     SELECT t.artist AS artist, SUM(pc.n) AS plays, COUNT(*) AS songs
     FROM pc JOIN tracks t ON t.id = pc.track_id
     WHERE t.artist IS NOT NULL
     GROUP BY t.artist COLLATE NOCASE
     ORDER BY plays DESC, artist COLLATE NOCASE
     LIMIT ?`,
    ...params,
    limit,
  );

  const topAlbums = await db.getAllAsync<TopAlbum>(
    `WITH ${cte}
     SELECT t.album AS album, COALESCE(t.album_artist, t.artist) AS artist, SUM(pc.n) AS plays, MAX(t.artwork_uri) AS artwork_uri
     FROM pc JOIN tracks t ON t.id = pc.track_id
     WHERE t.album IS NOT NULL
     GROUP BY t.album COLLATE NOCASE, COALESCE(t.album_artist, t.artist) COLLATE NOCASE
     ORDER BY plays DESC, album COLLATE NOCASE
     LIMIT ?`,
    ...params,
    limit,
  );

  return {
    summary: {
      plays: row?.plays ?? 0,
      listenedMs: row?.listened_ms ?? 0,
      songs: row?.songs ?? 0,
      artists: row?.artists ?? 0,
    },
    topTracks,
    topArtists,
    topAlbums,
  };
}

/** Most recent plays first (a song played twice appears twice). */
export function listHistory(db: SQLiteDatabase, limit = 100): Promise<HistoryEntry[]> {
  return db.getAllAsync<HistoryEntry>(
    `SELECT t.*, p.played_at AS played_at, p.id AS play_id
     FROM plays p JOIN tracks t ON t.id = p.track_id
     ORDER BY p.played_at DESC, p.id DESC
     LIMIT ?`,
    limit,
  );
}

/** Delete the listening history (play counts on songs are kept). */
export async function clearHistory(db: SQLiteDatabase): Promise<void> {
  await db.runAsync('DELETE FROM plays');
}

/** "3 h 20 min", "45 min", "under a minute". */
export function formatListened(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 1) return ms > 0 ? 'under a minute' : '0 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

/** "Just now", "5 min ago", "3 h ago", "1 day ago", "4 days ago", then a date. */
export function timeAgo(ts: number, now: number): string {
  const diff = Math.max(0, now - ts);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.floor(h / 24);
  if (days < 7) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  return new Date(ts).toLocaleDateString();
}
