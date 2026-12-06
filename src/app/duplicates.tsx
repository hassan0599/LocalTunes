import Ionicons from '@expo/vector-icons/Ionicons';
import { File } from 'expo-file-system';
import { useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { formatBytes } from '@/components/downloads/parts';
import { IconButton } from '@/components/IconButton';
import { StackScreen } from '@/components/StackScreen';
import { radius, TOUCH, useTheme } from '@/components/theme';
import type { Track } from '@/db/queries';
import { extensionOf, findDuplicates, type DuplicateGroup } from '@/services/library/duplicates';
import { removeDuplicates } from '@/services/library/manage';
import { playTracks } from '@/services/playback/PlaybackService';
import { formatTime } from '@/services/playback/queue';
import { useLibraryVersion } from '@/state/library';

type Group = DuplicateGroup<Track>;

const SOURCE_LABEL: Record<Track['source'], string> = {
  device: 'On this phone',
  imported: 'Imported',
  internet_archive: 'Downloaded',
  jamendo: 'Downloaded',
};

function fileSize(uri: string): number | null {
  try {
    const f = new File(uri);
    return f.exists ? f.size : null;
  } catch {
    return null;
  }
}

/** Find duplicate groups, reading file sizes only for songs that have a possible duplicate. */
async function scan(db: SQLiteDatabase): Promise<{ groups: Group[]; sizes: Map<number, number | null> }> {
  const tracks = await db.getAllAsync<Track>('SELECT * FROM tracks');
  const rough = findDuplicates(tracks);
  const sizes = new Map<number, number | null>();
  for (const g of rough) for (const t of g.tracks) sizes.set(t.id, fileSize(t.file_uri));
  return { groups: findDuplicates(tracks, sizes), sizes };
}

const groupKey = (g: Group) => g.tracks.map((t) => t.id).join('-');

export default function DuplicatesScreen() {
  const t = useTheme();
  const db = useSQLiteContext();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [sizes, setSizes] = useState<Map<number, number | null>>(new Map());
  /** Copy to keep per group (by group key); defaults to the suggested best copy. */
  const [keep, setKeep] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);

  const [version, setVersion] = useState(0);
  /** Scan again (after removing duplicates). */
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let alive = true;
    scan(db).then(
      (r) => {
        if (!alive) return;
        setGroups(r.groups);
        setSizes(r.sizes);
        setKeep({});
        setBusy(false);
      },
      (e) => {
        console.warn('duplicates: scan failed', e);
        if (!alive) return;
        setGroups([]);
        setBusy(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [db, version]);

  const keptOf = (g: Group) => g.tracks.find((tr) => tr.id === keep[groupKey(g)]) ?? g.tracks[0];

  const remove = (targets: Group[]) => {
    if (!targets.length) return;
    const removing = targets.reduce((n, g) => n + g.tracks.length - 1, 0);
    const onPhone = targets.reduce((n, g) => n + g.tracks.filter((tr) => tr !== keptOf(g) && tr.source === 'device').length, 0);
    const lines = [
      `${removing} ${removing === 1 ? 'copy' : 'copies'} will be removed from your library. Their playlist spots, play counts and listening history move to the copy you keep.`,
    ];
    if (removing - onPhone > 0) lines.push('Imported and downloaded files are deleted from app storage.');
    if (onPhone > 0) lines.push('Files on this phone stay on the phone; Local Tunes just stops showing them.');
    Alert.alert(targets.length === 1 ? 'Remove duplicate?' : `Remove duplicates of ${targets.length} songs?`, lines.join('\n\n'), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            for (const g of targets) {
              const kept = keptOf(g);
              await removeDuplicates(db, kept, g.tracks.filter((tr) => tr.id !== kept.id));
            }
          } catch (e) {
            Alert.alert('Couldn’t remove all duplicates', e instanceof Error ? e.message : String(e));
          } finally {
            useLibraryVersion.getState().bump();
            reload(); // the scan clears `busy` when the new results are in
          }
        },
      },
    ]);
  };

  if (!groups) {
    return (
      <StackScreen title="Duplicate songs">
        <View style={styles.center}>
          <ActivityIndicator color={t.accent} />
          <Text style={{ color: t.textMuted, marginTop: 12 }}>Looking for duplicates…</Text>
        </View>
      </StackScreen>
    );
  }

  return (
    <StackScreen title="Duplicate songs">
      <FlatList
        data={groups}
        keyExtractor={groupKey}
        extraData={keep}
        contentContainerStyle={{ paddingBottom: 24 }}
        ListHeaderComponent={
          groups.length ? (
            <View style={styles.header}>
              <Text style={{ color: t.textMuted }}>
                {groups.length} {groups.length === 1 ? 'song has' : 'songs have'} more than one copy. The suggested copy to keep is
                the best quality one; tap another copy to keep that instead.
              </Text>
              <Pressable
                onPress={() => remove(groups)}
                disabled={busy}
                style={({ pressed }) => [styles.primary, { backgroundColor: pressed ? t.accentPressed : t.accent, opacity: busy ? 0.5 : 1 }]}
                accessibilityRole="button"
              >
                {busy ? <ActivityIndicator color={t.onAccent} /> : <Text style={{ color: t.onAccent, fontWeight: '700' }}>Remove all duplicates</Text>}
              </Pressable>
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <View style={styles.center}>
            <Ionicons name="checkmark-circle-outline" size={48} color={t.textMuted} />
            <Text style={{ color: t.text, fontSize: 18, fontWeight: '700', marginTop: 8 }}>No duplicates</Text>
            <Text style={{ color: t.textMuted, textAlign: 'center' }}>
              Every song in your library is there once. Songs count as duplicates when the artist, title and length match.
            </Text>
          </View>
        }
        renderItem={({ item: g }) => {
          const kept = keptOf(g);
          const first = g.tracks[0];
          return (
            <View style={[styles.group, { backgroundColor: t.surface }]}>
              <View style={styles.groupHead}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, fontWeight: '700' }}>
                    {first.title}
                  </Text>
                  <Text numberOfLines={1} style={{ color: t.textMuted }}>
                    {first.artist} · {g.tracks.length} copies
                  </Text>
                </View>
                <Pressable onPress={() => remove([g])} disabled={busy} hitSlop={6} style={styles.groupBtn} accessibilityRole="button">
                  <Text style={{ color: t.accent, fontWeight: '700' }}>Remove {g.tracks.length - 1 === 1 ? 'other' : 'others'}</Text>
                </Pressable>
              </View>
              {g.tracks.map((tr) => {
                const isKept = tr.id === kept.id;
                const size = sizes.get(tr.id);
                const details = [
                  extensionOf(tr.file_uri).toUpperCase() || null,
                  size ? formatBytes(size) : null,
                  tr.duration_ms ? formatTime(tr.duration_ms / 1000) : null,
                  SOURCE_LABEL[tr.source],
                  tr.play_count ? `${tr.play_count} ${tr.play_count === 1 ? 'play' : 'plays'}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <Pressable
                    key={tr.id}
                    onPress={() => setKeep((k) => ({ ...k, [groupKey(g)]: tr.id }))}
                    style={({ pressed }) => [styles.copy, pressed && { backgroundColor: t.elevated }]}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: isKept }}
                    accessibilityLabel={`${isKept ? 'Keep' : 'Remove'}: ${tr.album ?? 'no album'}, ${details}`}
                  >
                    <Ionicons name={isKept ? 'radio-button-on' : 'radio-button-off'} size={22} color={isKept ? t.accent : t.textMuted} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ color: isKept ? t.text : t.textMuted, fontWeight: '600' }}>
                        {isKept ? 'Keep' : 'Remove'}
                        {tr.album ? ` · ${tr.album}` : ''}
                      </Text>
                      <Text numberOfLines={1} style={{ color: t.textMuted, fontSize: 13 }}>
                        {details}
                      </Text>
                    </View>
                    <IconButton icon="play-circle-outline" label={`Play this copy${tr.album ? ` from ${tr.album}` : ''}`} color={t.textMuted} onPress={() => playTracks([tr], 0)} />
                  </Pressable>
                );
              })}
            </View>
          );
        }}
      />
    </StackScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 6, marginTop: 48 },
  header: { padding: 16, gap: 12 },
  primary: { minHeight: TOUCH, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  group: { marginHorizontal: 16, marginBottom: 12, borderRadius: radius.lg, paddingVertical: 8 },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingBottom: 4 },
  groupBtn: { minHeight: TOUCH, justifyContent: 'center' },
  copy: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 14, paddingRight: 4, minHeight: 56 },
});
