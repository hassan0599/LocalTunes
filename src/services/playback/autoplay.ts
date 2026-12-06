/**
 * Autoplay: when the queue is about to run out, pick more songs from the library that
 * sound like what was just playing. Pure and unit-tested; PlaybackService decides when.
 *
 * A song is related to the last few songs played (the seeds) when it is by the same
 * artist (strongest), by a similar artist (from MusicBrainz, when known), or shares a
 * genre. Picks are a weighted random sample, so the same seeds don't always give the
 * same songs, with at most a few songs per artist. When too few songs are related, the
 * rest of the library fills in so the music keeps going.
 */
import type { Track } from '@/db/queries';
import { artistKeys } from '@/services/musicbrainz/match';

/** Setting: keep playing similar songs when the queue ends (on unless turned off). */
export const AUTOPLAY_KEY = 'player.autoplay';
/** How many songs are added each time the queue runs out. */
export const AUTOPLAY_BATCH = 10;
/** How many of the last songs in the queue steer the picks. */
export const AUTOPLAY_SEEDS = 3;
const MAX_PER_ARTIST = 3;

const W_SAME_ARTIST = 3;
const W_SIMILAR_ARTIST = 2;
const W_GENRE = 1.5;
const W_UNRELATED = 0.2;

export type AutoplayTrack = Pick<Track, 'id' | 'artist' | 'album_artist' | 'genre'>;

export function genresOf(genre: string | null | undefined): string[] {
  if (!genre) return [];
  return genre
    .split(/\s*[,;/]\s*/)
    .map((g) => g.trim().toLowerCase())
    .filter(Boolean);
}

function keysOf(t: AutoplayTrack): string[] {
  return [...artistKeys(t.artist), ...artistKeys(t.album_artist)];
}

/** How related `t` is to the seeds (0 = unrelated). */
export function relatedness(t: AutoplayTrack, seedArtists: Set<string>, similarArtists: Set<string>, seedGenres: Set<string>): number {
  const keys = keysOf(t);
  let w = 0;
  if (keys.some((k) => seedArtists.has(k))) w += W_SAME_ARTIST;
  else if (keys.some((k) => similarArtists.has(k))) w += W_SIMILAR_ARTIST;
  if (genresOf(t.genre).some((g) => seedGenres.has(g))) w += W_GENRE;
  return w;
}

export function pickAutoplay<T extends AutoplayTrack>(
  seeds: AutoplayTrack[],
  library: T[],
  opts: { exclude: Set<number>; similarArtists?: string[]; count?: number; random?: () => number },
): T[] {
  const { exclude, similarArtists = [], count = AUTOPLAY_BATCH, random = Math.random } = opts;
  const seedArtists = new Set(seeds.flatMap(keysOf));
  const similar = new Set(similarArtists.flatMap((a) => artistKeys(a)));
  const seedGenres = new Set(seeds.flatMap((s) => genresOf(s.genre)));

  const scored = library
    .filter((t) => !exclude.has(t.id))
    .map((t) => {
      const w = relatedness(t, seedArtists, similar, seedGenres);
      // Weighted random order (Efraimidis–Spirakis): larger weight → larger key on average.
      return { t, w, key: Math.pow(Math.max(random(), Number.MIN_VALUE), 1 / (w || W_UNRELATED)) };
    })
    .sort((a, b) => b.key - a.key);

  const picked: T[] = [];
  const perArtist = new Map<string, number>();
  const take = (tier: T[]) => {
    const skipped: T[] = [];
    for (const t of tier) {
      if (picked.length >= count) return;
      const artist = artistKeys(t.artist)[0] ?? '';
      const n = perArtist.get(artist) ?? 0;
      if (artist && n >= MAX_PER_ARTIST) {
        skipped.push(t);
        continue;
      }
      perArtist.set(artist, n + 1);
      picked.push(t);
    }
    // Not enough other artists in this tier: allow more songs per artist.
    for (const t of skipped) {
      if (picked.length >= count) return;
      picked.push(t);
    }
  };
  // Related songs first; unrelated ones only fill what's left.
  take(scored.filter((s) => s.w > 0).map((s) => s.t));
  take(scored.filter((s) => s.w === 0).map((s) => s.t));
  return picked;
}
