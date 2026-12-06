/// <reference types="jest" />

import { AUTOPLAY_BATCH, genresOf, pickAutoplay, type AutoplayTrack } from '../autoplay';

const T = (id: number, artist: string | null, genre: string | null = null, album_artist: string | null = null): AutoplayTrack => ({
  id,
  artist,
  genre,
  album_artist,
});

/** Deterministic pseudo-random numbers in (0, 1). */
function seeded(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

describe('genresOf', () => {
  it('splits and lowercases genre lists', () => {
    expect(genresOf('Jazz, Hard Bop;Swing / Blues')).toEqual(['jazz', 'hard bop', 'swing', 'blues']);
    expect(genresOf(null)).toEqual([]);
  });
});

describe('pickAutoplay', () => {
  it('never picks excluded songs (already in the queue)', () => {
    const lib = [T(1, 'A'), T(2, 'A'), T(3, 'B')];
    const picks = pickAutoplay([T(1, 'A')], lib, { exclude: new Set([1, 2]), random: seeded() });
    expect(picks.map((t) => t.id)).toEqual([3]);
  });

  it('picks related songs before unrelated ones', () => {
    const lib = [
      T(1, 'Miles Davis', 'Jazz'),
      T(2, 'Miles Davis', 'Jazz'),
      T(3, 'John Coltrane', 'Jazz'),
      T(4, 'Bill Evans'),
      ...Array.from({ length: 30 }, (_, i) => T(100 + i, `Pop ${i}`, 'Pop')),
    ];
    for (let seed = 1; seed < 20; seed++) {
      const picks = pickAutoplay([T(1, 'Miles Davis', 'Jazz')], lib, {
        exclude: new Set([1]),
        similarArtists: ['Bill Evans'],
        count: 3,
        random: seeded(seed),
      });
      expect(picks.map((t) => t.id).sort()).toEqual([2, 3, 4]);
    }
  });

  it('matches artists loosely ("The", featuring, album artist)', () => {
    const lib = [T(2, 'Beatles'), T(3, 'Someone feat. The Beatles'), T(4, 'Various', null, 'The Beatles'), T(5, 'Other')];
    const picks = pickAutoplay([T(1, 'The Beatles')], lib, { exclude: new Set([1]), count: 3, random: seeded() });
    expect(picks.map((t) => t.id).sort()).toEqual([2, 3, 4]);
  });

  it('keeps going with unrelated songs when nothing is related', () => {
    const lib = [T(2, 'X'), T(3, 'Y'), T(4, 'Z')];
    const picks = pickAutoplay([T(1, 'A', 'Jazz')], lib, { exclude: new Set([1]), random: seeded() });
    expect(picks.map((t) => t.id).sort()).toEqual([2, 3, 4]);
  });

  it('limits songs per artist when others are available, but fills from the same artist when not', () => {
    const lib = [...Array.from({ length: 8 }, (_, i) => T(10 + i, 'A')), T(20, 'B', 'Rock'), T(21, 'C', 'Rock')];
    const picks = pickAutoplay([T(1, 'A', 'Rock')], lib, { exclude: new Set([1]), count: 5, random: seeded() });
    const byA = picks.filter((t) => t.artist === 'A').length;
    expect(picks).toHaveLength(5);
    expect(byA).toBe(3);
    expect(picks.map((t) => t.id)).toEqual(expect.arrayContaining([20, 21]));

    const onlyA = pickAutoplay([T(1, 'A')], lib.slice(0, 8), { exclude: new Set([1]), count: 6, random: seeded() });
    expect(onlyA).toHaveLength(6);
  });

  it('returns at most a batch and no duplicates', () => {
    const lib = Array.from({ length: 50 }, (_, i) => T(i + 2, `Artist ${i % 7}`, i % 2 ? 'Jazz' : 'Rock'));
    const picks = pickAutoplay([T(1, 'Artist 1', 'Jazz')], lib, { exclude: new Set([1]), random: seeded() });
    expect(picks).toHaveLength(AUTOPLAY_BATCH);
    expect(new Set(picks.map((t) => t.id)).size).toBe(AUTOPLAY_BATCH);
  });

  it('varies the picks between runs', () => {
    const lib = Array.from({ length: 40 }, (_, i) => T(i + 2, `Artist ${i}`, 'Jazz'));
    const a = pickAutoplay([T(1, 'Z', 'Jazz')], lib, { exclude: new Set([1]), random: seeded(1) }).map((t) => t.id);
    const b = pickAutoplay([T(1, 'Z', 'Jazz')], lib, { exclude: new Set([1]), random: seeded(2) }).map((t) => t.id);
    expect(a).not.toEqual(b);
  });
});
