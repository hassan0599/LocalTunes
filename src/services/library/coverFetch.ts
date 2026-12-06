/**
 * "Find missing cover art": give every song without a cover one, in two passes.
 *
 * 1. Offline: a song on an album where another song already has a cover gets a copy of it.
 * 2. Online: albums with no cover at all are looked up on MusicBrainz (album + artist must
 *    match), and songs without an album by their title + artist; the cover comes from the
 *    Cover Art Archive. Each song gets its own copy of the image in app storage.
 *
 * Runs in the background (the screen can be left) and can be cancelled.
 */
import { Directory, File, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import { create } from 'zustand';

import type { Track } from '@/db/queries';
import { searchRecordings, searchReleaseGroups } from '@/services/musicbrainz/api';
import { artistKeys, normalize } from '@/services/musicbrainz/match';
import type { MbRecording, MbReleaseGroup } from '@/services/musicbrainz/types';
import { refreshQueueTracks } from '@/services/playback/PlaybackService';
import { useLibraryVersion } from '@/state/library';
import { useNetwork } from '@/state/network';

import { fillMissingCover } from './manage';

export type CoverTrack = Pick<Track, 'id' | 'title' | 'artist' | 'album' | 'album_artist' | 'artwork_uri'>;

export interface CoverGroup {
  /** What to look up: an album (with its artist) or a single song. */
  kind: 'album' | 'song';
  title: string;
  artist: string | null;
  /** A song in the group that already has a cover, if any. */
  donor: string | null;
  /** Songs that need a cover. */
  missing: number[];
}

/** Albums (by name + album artist) and album-less songs that have songs without a cover. */
export function groupMissingCovers(tracks: CoverTrack[]): CoverGroup[] {
  const albums = new Map<string, CoverGroup>();
  const songs: CoverGroup[] = [];
  for (const t of tracks) {
    const artist = t.album_artist ?? t.artist;
    if (t.album && normalize(t.album)) {
      const key = `${normalize(t.album)}|${normalize(artist)}`;
      let g = albums.get(key);
      if (!g) {
        g = { kind: 'album', title: t.album, artist, donor: null, missing: [] };
        albums.set(key, g);
      }
      if (t.artwork_uri) g.donor ??= t.artwork_uri;
      else g.missing.push(t.id);
    } else if (!t.artwork_uri) {
      songs.push({ kind: 'song', title: t.title, artist: t.artist, donor: null, missing: [t.id] });
    }
  }
  return [...[...albums.values()].filter((g) => g.missing.length), ...songs];
}

function sameArtist(ours: string | null, credit: string, artists: { name: string }[]): boolean {
  const mine = artistKeys(ours);
  if (!mine.length) return false;
  const theirs = new Set([...artistKeys(credit), ...artists.flatMap((a) => artistKeys(a.name))]);
  return mine.some((k) => theirs.has(k));
}

/** Release groups whose title and artist both match, best first (albums before singles/EPs). */
export function matchReleaseGroups(items: MbReleaseGroup[], album: string, artist: string | null): MbReleaseGroup[] {
  const want = normalize(album);
  return items
    .filter((rg) => normalize(rg.title) === want && sameArtist(artist, rg.artistCredit, rg.artists))
    .sort((a, b) => Number(b.primaryType === 'Album') - Number(a.primaryType === 'Album'));
}

/** Release groups of recordings whose title and artist match. */
export function matchRecordings(items: MbRecording[], title: string, artist: string | null): string[] {
  const want = normalize(title);
  const ids = items
    .filter((r) => r.releaseGroup && normalize(r.title) === want && sameArtist(artist, r.artistCredit, r.artists))
    .map((r) => r.releaseGroup!.id);
  return [...new Set(ids)];
}

// ---------------------------------------------------------------- background job

export interface CoverJobState {
  status: 'idle' | 'running' | 'done' | 'cancelled';
  done: number;
  total: number;
  /** Songs that got a cover in this run. */
  covered: number;
  /** Albums / songs looked up online without finding a cover. */
  notFound: number;
  /** The run skipped online lookups because the phone was offline. */
  offline: boolean;
}

export const useCoverJob = create<CoverJobState>(() => ({ status: 'idle', done: 0, total: 0, covered: 0, notFound: 0, offline: false }));

let cancelled = false;
/** Tries per album/song: a release group can exist without a cover; another match may have one. */
const MAX_CANDIDATES = 3;

const tmpDir = () => new Directory(Paths.cache, 'cover-fetch');

export function coverArtUrl(releaseGroupId: string): string {
  return `https://coverartarchive.org/release-group/${releaseGroupId}/front-500`;
}

function listCoverTracks(db: SQLiteDatabase): Promise<CoverTrack[]> {
  return db.getAllAsync<CoverTrack>('SELECT id, title, artist, album, album_artist, artwork_uri FROM tracks');
}

/** Songs without a cover (for the screen's summary). */
export async function countMissingCovers(db: SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM tracks WHERE artwork_uri IS NULL');
  return row?.n ?? 0;
}

export function cancelCoverJob() {
  cancelled = true;
}

/** Start finding covers (does nothing if a run is already going). */
export function startCoverJob(db: SQLiteDatabase): void {
  if (useCoverJob.getState().status === 'running') return;
  cancelled = false;
  useCoverJob.setState({ status: 'running', done: 0, total: 0, covered: 0, notFound: 0, offline: false });
  void runCoverJob(db)
    .catch((e) => console.warn('cover art: run failed', e))
    .finally(() => {
      useCoverJob.setState({ status: cancelled ? 'cancelled' : 'done' });
      useLibraryVersion.getState().bump();
      void refreshQueueTracks().catch(() => {});
      try {
        const d = tmpDir();
        if (d.exists) d.delete();
      } catch {
        // Temporary files: the OS clears the cache eventually.
      }
    });
}

async function runCoverJob(db: SQLiteDatabase): Promise<void> {
  const groups = groupMissingCovers(await listCoverTracks(db));
  const local = groups.filter((g) => g.donor);
  const online = groups.filter((g) => !g.donor && g.artist);
  const isOnline = useNetwork.getState().online;
  useCoverJob.setState({ total: local.length + (isOnline ? online.length : 0), offline: !isOnline && online.length > 0 });

  const bump = () => useCoverJob.setState((s) => ({ done: s.done + 1 }));
  const add = (n: number) => useCoverJob.setState((s) => ({ covered: s.covered + n }));

  for (const g of local) {
    if (cancelled) return;
    try {
      add(await fillMissingCover(db, g.missing, new File(g.donor!)));
    } catch (e) {
      console.warn('cover art: copy failed', g.title, e);
    }
    bump();
  }
  if (local.length) useLibraryVersion.getState().bump();
  if (!isOnline) return;

  tmpDir().create({ intermediates: true, idempotent: true });
  for (const g of online) {
    if (cancelled) return;
    let n = 0;
    try {
      n = await lookUp(db, g);
    } catch (e) {
      console.warn('cover art: lookup failed', g.title, e);
    }
    if (n) {
      add(n);
      useLibraryVersion.getState().bump();
    } else {
      useCoverJob.setState((s) => ({ notFound: s.notFound + 1 }));
    }
    bump();
  }
}

/** Find a cover for one album or song online; returns how many songs got it. */
async function lookUp(db: SQLiteDatabase, g: CoverGroup): Promise<number> {
  const ctx = { db, online: true };
  const query = `${g.title} ${g.artist ?? ''}`.trim();
  const candidates =
    g.kind === 'album'
      ? matchReleaseGroups((await searchReleaseGroups(ctx, query)).data.items, g.title, g.artist).map((rg) => rg.id)
      : matchRecordings((await searchRecordings(ctx, query)).data.items, g.title, g.artist);

  for (const id of candidates.slice(0, MAX_CANDIDATES)) {
    if (cancelled) return 0;
    const file = new File(tmpDir(), `${id}.jpg`);
    try {
      if (!file.exists) await File.downloadFileAsync(coverArtUrl(id), file, { idempotent: true });
    } catch {
      // 404: this release group has no cover; try the next match.
      continue;
    }
    return fillMissingCover(db, g.missing, file);
  }
  return 0;
}
