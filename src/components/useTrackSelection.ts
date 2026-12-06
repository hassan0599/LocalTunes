import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { BackHandler } from 'react-native';

import type { Track } from '@/db/queries';

export interface TrackSelection {
  /** In selection mode (rows toggle instead of playing). */
  active: boolean;
  ids: ReadonlySet<number>;
  /** Enter selection mode, optionally with one song already selected. */
  start: (id?: number) => void;
  toggle: (track: Track) => void;
  /** Select every song in `tracks`, or clear when all of them already are. */
  toggleAll: (tracks: Track[]) => void;
  clear: () => void;
}

/**
 * Multi-select state for a song list. Android's back button leaves selection mode first.
 * Selection is by song, so a song listed twice (in a playlist) is selected in both places.
 */
export function useTrackSelection(): TrackSelection {
  const [active, setActive] = useState(false);
  const [ids, setIds] = useState<ReadonlySet<number>>(() => new Set());

  const clear = useCallback(() => {
    setActive(false);
    setIds(new Set());
  }, []);

  const start = useCallback((id?: number) => {
    setActive(true);
    setIds(id === undefined ? new Set() : new Set([id]));
  }, []);

  const toggle = useCallback((track: Track) => {
    setIds((prev) => {
      const next = new Set(prev);
      if (next.has(track.id)) next.delete(track.id);
      else next.add(track.id);
      return next;
    });
  }, []);

  const toggleAll = useCallback((tracks: Track[]) => {
    setIds((prev) => (tracks.length && tracks.every((t) => prev.has(t.id)) ? new Set() : new Set(tracks.map((t) => t.id))));
  }, []);

  // Only while this screen is focused, so back on another screen isn't swallowed.
  useFocusEffect(
    useCallback(() => {
      if (!active) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        clear();
        return true;
      });
      return () => sub.remove();
    }, [active, clear]),
  );

  return useMemo(() => ({ active, ids, start, toggle, toggleAll, clear }), [active, ids, start, toggle, toggleAll, clear]);
}

/** The selected songs, in list order and without repeats. */
export function selectedTracks(tracks: Track[], ids: ReadonlySet<number>): Track[] {
  const seen = new Set<number>();
  return tracks.filter((t) => {
    if (!ids.has(t.id) || seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
}
