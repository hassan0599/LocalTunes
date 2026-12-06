/**
 * Library changes with side effects beyond the database: the player queue, files in app
 * storage, and device songs that must stay out of later scans.
 */
import { File } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';

import { deleteTrack, setTrackArtwork, type Track } from '@/db/queries';
import { ignoreDeviceAssets } from '@/services/media/deviceScan';
import { coversDir, deleteOwnedFiles } from '@/services/media/importer';
import { refreshQueueTracks, removeFromQueue } from '@/services/playback/PlaybackService';
import { useLibraryVersion } from '@/state/library';

import { mergeDuplicateRows } from './duplicates';

type Removable = Pick<Track, 'id' | 'file_uri' | 'artwork_uri' | 'device_id'>;

/** Delete a cover file in app storage once no song uses it any more. */
export async function deleteCoverIfUnused(db: SQLiteDatabase, uri: string | null): Promise<void> {
  if (!uri) return;
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM tracks WHERE artwork_uri = ?', uri);
  if (!row?.n) deleteOwnedFiles(null, uri);
}

/** After rows are gone: drop them from the queue, delete owned files, keep device songs out of rescans. */
async function cleanUp(db: SQLiteDatabase, removed: Removable[]) {
  for (const t of removed) {
    removeFromQueue(t.id);
    // Only files in app storage (imports, downloads, covers) are deleted, never device files.
    deleteOwnedFiles(t.file_uri, null);
    await deleteCoverIfUnused(db, t.artwork_uri);
  }
  const deviceIds = removed.map((t) => t.device_id).filter((id): id is string => !!id);
  if (deviceIds.length) await ignoreDeviceAssets(db, deviceIds);
}

/** Delete songs from the library (and their files, when the app owns them). */
export async function deleteTracks(db: SQLiteDatabase, tracks: Removable[]): Promise<void> {
  for (const t of tracks) await deleteTrack(db, t.id);
  await cleanUp(db, tracks);
  useLibraryVersion.getState().bump();
}

/** Keep `keep`, remove `others`, moving their playlists, history and play counts to `keep`. */
export async function removeDuplicates(db: SQLiteDatabase, keep: Removable, others: Removable[]): Promise<void> {
  const remove = others.filter((t) => t.id !== keep.id);
  if (!remove.length) return;
  await mergeDuplicateRows(db, keep.id, remove.map((t) => t.id));
  // The kept file must never be deleted, even if a removed row pointed at the same file.
  await cleanUp(
    db,
    remove.map((t) => (t.file_uri === keep.file_uri ? { ...t, file_uri: '' } : t)),
  );
}

const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/jpg': 'jpg' };

/** File extension for an image MIME type, or null when it isn't an image we can show. */
export function imageExtension(mime: string | null | undefined): string | null {
  if (!mime) return null;
  return IMAGE_EXT[mime.toLowerCase()] ?? null;
}

/**
 * Give each song its own copy of an image file as cover art (a new file name each time,
 * so the image cache can't show the old cover), then delete covers no longer used.
 */
export async function setCoverFromFile(db: SQLiteDatabase, trackIds: number[], source: File, ext: string): Promise<void> {
  coversDir().create({ intermediates: true, idempotent: true });
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  for (const id of trackIds) {
    const old = await db.getFirstAsync<{ artwork_uri: string | null }>('SELECT artwork_uri FROM tracks WHERE id = ?', id);
    if (!old) continue;
    const dest = new File(coversDir(), `${id}-${stamp}.${ext}`);
    await source.copy(dest);
    await setTrackArtwork(db, id, dest.uri);
    await deleteCoverIfUnused(db, old.artwork_uri);
  }
  useLibraryVersion.getState().bump();
  await refreshQueueTracks();
}

/**
 * Give the songs among `trackIds` that still have no cover their own copy of `source`.
 * Songs deleted or given a cover meanwhile are skipped. Returns how many got one.
 */
export async function fillMissingCover(db: SQLiteDatabase, trackIds: number[], source: File): Promise<number> {
  if (!trackIds.length || !source.exists) return 0;
  const rows = await db.getAllAsync<{ id: number }>(
    'SELECT id FROM tracks WHERE artwork_uri IS NULL AND id IN (SELECT value FROM json_each(?))',
    JSON.stringify(trackIds),
  );
  if (!rows.length) return 0;
  coversDir().create({ intermediates: true, idempotent: true });
  const ext = /\.(png|webp)$/i.exec(source.uri)?.[1].toLowerCase() ?? 'jpg';
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  for (const { id } of rows) {
    const dest = new File(coversDir(), `${id}-${stamp}.${ext}`);
    await source.copy(dest);
    await setTrackArtwork(db, id, dest.uri);
  }
  return rows.length;
}
