import { useSQLiteContext } from 'expo-sqlite';
import { StyleSheet, Text, View } from 'react-native';

import type { Track } from '@/db/queries';

import { IconButton } from './IconButton';
import type { SheetOption } from './Sheet';
import { radius, useTheme } from './theme';
import { pickPlaylist, showBatchActions } from './trackActions';
import { selectedTracks, type TrackSelection } from './useTrackSelection';

interface Props {
  selection: TrackSelection;
  /** Every song in the list, in display order. */
  tracks: Track[];
  /** Extra actions for this list (e.g. "Remove from this playlist"). */
  extraActions?: (selected: Track[]) => SheetOption[];
}

/** Bottom bar while choosing several songs: count, select all, add to playlist, more actions. */
export function SelectionBar({ selection, tracks, extraActions }: Props) {
  const t = useTheme();
  const db = useSQLiteContext();
  if (!selection.active) return null;
  const chosen = selectedTracks(tracks, selection.ids);
  const n = chosen.length;
  const all = tracks.length > 0 && tracks.every((tr) => selection.ids.has(tr.id));
  return (
    <View style={[styles.bar, { backgroundColor: t.elevated, borderColor: t.border }]}>
      <IconButton icon="close" label="Stop selecting" onPress={selection.clear} />
      <Text style={[styles.count, { color: t.text }]} accessibilityLiveRegion="polite">
        {n ? `${n} selected` : 'Select songs'}
      </Text>
      <IconButton
        icon={all ? 'checkmark-done-circle' : 'checkmark-done-circle-outline'}
        label={all ? 'Clear selection' : 'Select all'}
        color={all ? t.accent : t.text}
        onPress={() => selection.toggleAll(tracks)}
        disabled={!tracks.length}
      />
      <IconButton
        icon="add-circle-outline"
        label={`Add ${n} ${n === 1 ? 'song' : 'songs'} to a playlist`}
        onPress={() => void pickPlaylist(db, chosen.map((tr) => tr.id), `${n} ${n === 1 ? 'song' : 'songs'}`, selection.clear)}
        disabled={!n}
      />
      <IconButton
        icon="ellipsis-vertical"
        label="More actions for the selected songs"
        onPress={() => showBatchActions(db, chosen, selection.clear, extraActions?.(chosen))}
        disabled={!n}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 8,
    marginBottom: 6,
    paddingHorizontal: 4,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  count: { flex: 1, fontSize: 16, fontWeight: '700', marginLeft: 4 },
});
