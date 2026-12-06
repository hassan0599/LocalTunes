/**
 * Duplicate finder: songs with the same artist and title (compared loosely: case,
 * accents, "feat." and "(Remastered)" don't matter, but "(Live)" or "(Remix)" do) whose
 * lengths are within a few seconds. Songs without an artist or a known length are never
 * grouped, so untagged "Track 01" files aren't mistaken for each other.
 *
 * In each group the best copy is suggested to keep: lossless first, then the higher
 * bitrate (file size per second), then the one with cover art, the more played, the
 * older. Removing the others moves their playlist entries, listening history and play
 * counts onto the kept copy, so nothing the user built is lost.
 */
import type { SQLiteDatabase } from 'expo-sqlite';

import type { Track } from '@/db/queries';
import { normalize } from '@/services/musicbrainz/match';

/** Lengths within this many ms count as the same recording. */
export const DURATION_TOLERANCE_MS = 3000;

const LOSSLESS = new Set(['flac', 'wav', 'aif', 'aiff', 'ape', 'wv', 'alac']);

export type DupTrack = Pick<
  Track,
  'id' | 'title' | 'artist' | 'album' | 'duration_ms' | 'file_uri' | 'artwork_uri' | 'play_count' | 'added_at' | 'source'
>;

export interface DuplicateGroup<T extends DupTrack = DupTrack> {
  /** Best copy first. */
  tracks: T[];
}

export function extensionOf(uri: string): string {
  const path = uri.split('?')[0];
  const m = /\.([a-z0-9]{2,5})$/i.exec(path);
  return m ? m[1].toLowerCase() : '';
}

export function isLossless(uri: string): boolean {
  return LOSSLESS.has(extensionOf(uri));
}

function key(t: DupTrack): string | null {
  const artist = normalize(t.artist);
  const title = normalize(t.title);
  if (!artist || !title || !t.duration_ms) return null;
  return `${artist}|${title}`;
}

/** Compare two copies: negative when `a` is the better one to keep. */
export function compareCopies(a: DupTrack, b: DupTrack, sizes: ReadonlyMap<number, number | null> = new Map()): number {
  const lossless = Number(isLossless(b.file_uri)) - Number(isLossless(a.file_uri));
  if (lossless) return lossless;
  const rate = (t: DupTrack) => {
    const size = sizes.get(t.id);
    return size && t.duration_ms ? size / t.duration_ms : null;
  };
  const ra = rate(a);
  const rb = rate(b);
  // Ignore tiny differences (tags, cover art inside the file): 5% or more is a real bitrate gap.
  if (ra != null && rb != null && Math.abs(ra - rb) / Math.max(ra, rb) >= 0.05) return rb - ra;
  const art = Number(!!b.artwork_uri) - Number(!!a.artwork_uri);
  if (art) return art;
  if (a.play_count !== b.play_count) return b.play_count - a.play_count;
  if (a.added_at !== b.added_at) return a.added_at - b.added_at;
  return a.id - b.id;
}

export function findDuplicates<T extends DupTrack>(tracks: T[], sizes: ReadonlyMap<number, number | null> = new Map()): DuplicateGroup<T>[] {
  const byKey = new Map<string, T[]>();
  for (const t of tracks) {
    const k = key(t);
    if (!k) continue;
    const list = byKey.get(k);
    if (list) list.push(t);
    else byKey.set(k, [t]);
  }

  const groups: DuplicateGroup<T>[] = [];
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.duration_ms! - b.duration_ms!);
    // Split into runs whose lengths are all within the tolerance of the run's shortest song.
    let run: T[] = [];
    const flush = () => {
      if (run.length > 1) groups.push({ tracks: [...run].sort((a, b) => compareCopies(a, b, sizes)) });
    };
    for (const t of list) {
      if (run.length && t.duration_ms! - run[0].duration_ms! > DURATION_TOLERANCE_MS) {
        flush();
        run = [];
      }
      run.push(t);
    }
    flush();
  }
  return groups.sort(
    (a, b) =>
      (a.tracks[0].artist ?? '').localeCompare(b.tracks[0].artist ?? '', undefined, { sensitivity: 'base' }) ||
      a.tracks[0].title.localeCompare(b.tracks[0].title, undefined, { sensitivity: 'base' }),
  );
}

/**
 * Database side of removing duplicates: playlist entries, listening history, play counts
 * and saved lyrics move to `keepId`, then the other rows are deleted. Files and the
 * player queue are the caller's job.
 */
export async function mergeDuplicateRows(db: SQLiteDatabase, keepId: number, removeIds: number[]): Promise<void> {
  const remove = removeIds.filter((id) => id !== keepId);
  if (!remove.length) return;
  const ids = JSON.stringify(remove);
  const IN = 'IN (SELECT value FROM json_each(?))';
  await db.withTransactionAsync(async () => {
    await db.runAsync(`UPDATE playlist_tracks SET track_id = ? WHERE track_id ${IN}`, keepId, ids);
    await db.runAsync(`UPDATE plays SET track_id = ? WHERE track_id ${IN}`, keepId, ids);
    await db.runAsync(
      `UPDATE tracks SET
         play_count = play_count + (SELECT COALESCE(SUM(play_count), 0) FROM tracks WHERE id ${IN}),
         last_played_at = NULLIF(MAX(COALESCE(last_played_at, 0), (SELECT COALESCE(MAX(last_played_at), 0) FROM tracks WHERE id ${IN})), 0)
       WHERE id = ?`,
      ids,
      ids,
      keepId,
    );
    // Keep lyrics found for a removed copy if the kept one has none (OR IGNORE: it has some).
    await db.runAsync(`UPDATE OR IGNORE lyrics SET track_id = ? WHERE track_id ${IN}`, keepId, ids);
    await db.runAsync(`DELETE FROM tracks WHERE id ${IN}`, ids);
  });
}
