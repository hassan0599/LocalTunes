/// <reference types="jest" />

import type { MbRecording, MbReleaseGroup } from '@/services/musicbrainz/types';

import { groupMissingCovers, matchRecordings, matchReleaseGroups, type CoverTrack } from '../coverFetch';

jest.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }));
jest.mock('@/services/playback/PlaybackService', () => ({ refreshQueueTracks: jest.fn(async () => {}) }));
jest.mock('../manage', () => ({ fillMissingCover: jest.fn(async () => 0) }));

let id = 1;
const T = (over: Partial<CoverTrack>): CoverTrack => ({
  id: id++,
  title: 'Song',
  artist: 'Artist',
  album: null,
  album_artist: null,
  artwork_uri: null,
  ...over,
});

const RG = (over: Partial<MbReleaseGroup>): MbReleaseGroup => ({
  id: 'rg',
  title: 'Album',
  primaryType: 'Album',
  secondaryTypes: [],
  artistCredit: 'Artist',
  artists: [{ id: 'a', name: 'Artist' }],
  ...over,
});

describe('groupMissingCovers', () => {
  it('groups album songs (copying from a sibling when one has a cover) and lists album-less songs', () => {
    const withArt = T({ album: 'LP', artwork_uri: 'file:///c/1.jpg' });
    const sibling = T({ album: 'lp' }); // same album, different case
    const bare1 = T({ album: 'Other', artist: 'B' });
    const bare2 = T({ album: 'Other', artist: 'B' });
    const single = T({ title: 'Single' });
    const covered = T({ title: 'Has art', artwork_uri: 'file:///c/2.jpg' });
    const groups = groupMissingCovers([withArt, sibling, bare1, bare2, single, covered]);
    expect(groups).toEqual([
      { kind: 'album', title: 'LP', artist: 'Artist', donor: 'file:///c/1.jpg', missing: [sibling.id] },
      { kind: 'album', title: 'Other', artist: 'B', donor: null, missing: [bare1.id, bare2.id] },
      { kind: 'song', title: 'Single', artist: 'Artist', donor: null, missing: [single.id] },
    ]);
  });

  it('keeps albums by different artists apart and prefers the album artist', () => {
    const a = T({ album: 'Greatest Hits', artist: 'X' });
    const b = T({ album: 'Greatest Hits', artist: 'Y' });
    const c = T({ album: 'Greatest Hits', artist: 'Z feat. Q', album_artist: 'X' });
    const groups = groupMissingCovers([a, b, c]);
    expect(groups.map((g) => [g.artist, g.missing])).toEqual([
      ['X', [a.id, c.id]],
      ['Y', [b.id]],
    ]);
  });

  it('skips albums whose songs all have covers', () => {
    expect(groupMissingCovers([T({ album: 'LP', artwork_uri: 'x' }), T({ album: 'LP', artwork_uri: 'y' })])).toEqual([]);
  });
});

describe('matching MusicBrainz results', () => {
  it('needs the album title and the artist to match, albums first', () => {
    const items = [
      RG({ id: 'wrong-artist', artistCredit: 'Someone Else', artists: [{ id: 'b', name: 'Someone Else' }] }),
      RG({ id: 'single', primaryType: 'Single' }),
      RG({ id: 'album', title: 'Album (Remastered)' }),
      RG({ id: 'other-title', title: 'Album 2' }),
    ];
    expect(matchReleaseGroups(items, 'album', 'The Artist').map((rg) => rg.id)).toEqual(['album', 'single']);
    expect(matchReleaseGroups(items, 'Album', null)).toEqual([]);
  });

  it('matches recordings by title and artist and returns their release groups once', () => {
    const rec = (over: Partial<MbRecording>): MbRecording => ({
      id: 'r',
      title: 'Song',
      artistCredit: 'Artist',
      artists: [{ id: 'a', name: 'Artist' }],
      releaseGroup: { id: 'rg1', title: 'LP' },
      ...over,
    });
    const items = [
      rec({ id: '1' }),
      rec({ id: '2' }), // same release group
      rec({ id: '3', releaseGroup: { id: 'rg2', title: 'Best of' } }),
      rec({ id: '4', title: 'Song (Live)', releaseGroup: { id: 'live', title: 'Live' } }),
      rec({ id: '5', releaseGroup: undefined }),
      rec({ id: '6', artistCredit: 'Other', artists: [], releaseGroup: { id: 'x', title: 'X' } }),
    ];
    expect(matchRecordings(items, 'Song', 'Artist feat. Guest')).toEqual(['rg1', 'rg2']);
  });
});
